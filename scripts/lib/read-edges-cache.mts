import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pidAlive } from "./arbiter-proc.js";
import { sweepDeadAsides, writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import type {
	Entry,
	Frame,
	ListFilter,
	Lists,
	ParseStore,
	ParseStores,
} from "./derive-ledger.mts";
import { listSpec } from "./derive-ledger.mts";
import { readText } from "./file-read.js";
import { GIT_TIMEOUT_MS, gitCommonDir } from "./git.js";
import { objectOrThrow } from "./json-shape.mts";
import { entryAt } from "./list-entry.mts";
import { loadedSources } from "./loaded-graph.mts";
import { noop } from "./noop.js";
import type { ParseCache } from "./read-edges-manifest.mts";
import { coreRoot } from "./script-path.js";

const FORMAT = 2;

// guess, workflow-core#6740: one version file per deriver code change; four cover worktrees on neighbouring bases
const KEPT_VERSIONS = 4;

// guess, workflow-core#7922: 64 bits of the digest name a version file with no collision among the few kept
const VERSION_HEX_CHARS = 16;

interface Group {
	deriver: string;
	subdir: string;
	parsed: string;
}
const STEPS: Group = {
	deriver: path.join(import.meta.dirname, "test-read-edges.js"),
	subdir: "",
	parsed: "file",
};
const LAUNCHES: Group = {
	deriver: path.join(import.meta.dirname, "read-edges-manifest.mts"),
	subdir: "launches",
	parsed: "launch",
};

type PathState = string | 0;
interface Row {
	value: number[][];
	files: number[];
	checks: [number[], number[]];
	warnings: number[];
	lists: [number, string][];
	literals: [number, number, number][];
}
interface Table {
	strings: string[];
	states: PathState[];
	parses: Map<string, Map<string, Row>>;
}

const sha1 = (text: string): string =>
	crypto.createHash("sha1").update(text).digest("hex");

const blobSha = (content: string): string =>
	sha1(`blob ${Buffer.byteLength(content, "utf8")}\0${content}`);

const versions = new Map<string, string>();

function codeVersion(deriver: string): string {
	const known = versions.get(deriver);
	if (known !== undefined) return known;
	const loaded = loadedSources([deriver], coreRoot());
	if (!loaded.has(path.relative(coreRoot(), deriver)))
		throw new Error("derive cache: the deriver's module graph is not loaded");
	const hash = crypto
		.createHash("sha1")
		.update(`format ${FORMAT}\n`)
		.update(fs.readFileSync(import.meta.filename));
	for (const [rel, source] of [...loaded].sort(([x], [y]) => (x < y ? -1 : 1)))
		hash.update(`${rel}\0${source}\0`);
	const version = hash.digest("hex").slice(0, VERSION_HEX_CHARS);
	versions.set(deriver, version);
	return version;
}

function readCacheDir(root: string): string | null {
	const common = gitCommonDir(root, { timeout: GIT_TIMEOUT_MS });
	if (common === null) return null;
	return path.join(path.resolve(root, common), "workflow-core", "read-edges");
}

const NO_LITERAL = -1;

function list(v: unknown, what: string): unknown[] {
	if (!Array.isArray(v)) throw new Error(`${what} is no array`);
	return v;
}

function asText(v: unknown, what: string): string {
	if (typeof v !== "string") throw new Error(`${what} is no string`);
	return v;
}

function pathState(v: unknown): PathState {
	if (v === 0 || typeof v === "string") return v;
	throw new Error(`a path state reads ${JSON.stringify(v)}`);
}

function decodeRow(raw: unknown, what: string, strings: string[]): Row {
	const id = (v: unknown): number => {
		if (typeof v !== "number" || strings[v] === undefined)
			throw new Error(`${what} names no string at ${JSON.stringify(v)}`);
		return v;
	};
	const ids = (v: unknown): number[] => list(v, what).map(id);
	const [value, files, checks, warnings, lists, literals] = list(raw, what);
	const [present, absent] = list(checks, what);
	return {
		value: list(value, what).map(ids),
		files: ids(files),
		checks: [ids(present), ids(absent)],
		warnings: ids(warnings),
		lists: list(lists, what).map((l) => {
			const [key, sha] = list(l, what);
			const at = id(key);
			listSpec(JSON.parse(entryAt(strings, at, what)));
			return [at, asText(sha, what)];
		}),
		literals: list(literals, what).map((l) => {
			const [module, name, literal] = list(l, what);
			return [
				id(module),
				id(name),
				literal === NO_LITERAL ? NO_LITERAL : id(literal),
			];
		}),
	};
}

function decode(raw: unknown): Table {
	const stored = objectOrThrow(raw, "its stored table");
	const strings = list(stored.strings, "its string table").map((p) =>
		asText(p, "a string"),
	);
	const states = list(stored.states, "its state table").map(pathState);
	if (strings.length !== states.length)
		throw new Error("its string and state tables differ in length");
	const parses = new Map(
		Object.entries(objectOrThrow(stored.parses, "its parses")).map(
			([kind, rows]): [string, Map<string, Row>] => [
				kind,
				new Map(
					Object.entries(objectOrThrow(rows, `its ${kind} parses`)).map(
						([p, row]): [string, Row] => [
							p,
							decodeRow(row, `${p}'s ${kind} parse`, strings),
						],
					),
				),
			],
		),
	);
	return { strings, states, parses };
}

function encode(
	{ strings, parses }: Pick<Table, "strings" | "parses">,
	shaOf: (p: string) => string,
) {
	const kept: string[] = [];
	const at = new Map<number, number>();
	const read = new Set<number>();
	const id = (i: number): number => {
		let to = at.get(i);
		if (to === undefined) {
			to = kept.push(entryAt(strings, i, "derive cache string")) - 1;
			at.set(i, to);
		}
		return to;
	};
	const readId = (i: number): number => {
		const to = id(i);
		read.add(to);
		return to;
	};
	const encodeRow = (r: Row) => [
		r.value.map((v) => v.map(id)),
		r.files.map(readId),
		r.checks.map((c) => c.map(id)),
		r.warnings.map(id),
		r.lists.map(([key, sha]) => [id(key), sha]),
		r.literals.map(([module, name, literal]) => [
			readId(module),
			id(name),
			literal === NO_LITERAL ? NO_LITERAL : id(literal),
		]),
	];
	const encoded = Object.fromEntries(
		[...parses].map(([kind, rows]) => [
			kind,
			Object.fromEntries([...rows].map(([p, r]) => [p, encodeRow(r)])),
		]),
	);
	return {
		strings: kept,
		states: kept.map((p, i): PathState => (read.has(i) ? shaOf(p) : 0)),
		parses: encoded,
	};
}

const emptyTable = (): Table => ({
	strings: [],
	states: [],
	parses: new Map(),
});

function load(file: string): Table & { why: string | null } {
	const none = emptyTable();
	const got = readText(file);
	if (got.state === "absent")
		return { ...none, why: `no derive cache at ${file} yet` };
	if (got.state === "unreadable")
		return {
			...none,
			why: `the derive cache at ${file} would not read (${got.message})`,
		};
	const text = got.data;
	try {
		return { ...decode(JSON.parse(text)), why: null };
	} catch (err) {
		return {
			...none,
			why: `the derive cache at ${file} would not read (${caught(err).message})`,
		};
	}
}

function prune(dir: string, keep: string): void {
	sweepDeadAsides(dir, pidAlive);
	const held = fs
		.readdirSync(dir)
		.filter((f) => f.endsWith(".json") && f !== keep)
		.flatMap((f) => {
			const stat = fs.statSync(path.join(dir, f), { throwIfNoEntry: false });
			return stat ? [{ f, at: stat.mtimeMs }] : [];
		})
		.sort((a, b) => b.at - a.at);
	for (const { f } of held.slice(KEPT_VERSIONS - 1))
		fs.rmSync(path.join(dir, f), { force: true });
}

interface Tree {
	has: (p: string) => boolean;
	shaOf: (p: string) => string;
	listShaOf: (key: string) => string;
	literalOf: (module: string, name: string) => string | null;
}

interface TreeReaders {
	tracked: Set<string>;
	read: (p: string) => string;
	filterOf: ListFilter;
	literalOf: Tree["literalOf"];
}

function hashTree({ tracked, read, filterOf, literalOf }: TreeReaders): Tree {
	const shas = new Map<string, string>();
	const shaOf = (p: string): string => {
		let s = shas.get(p);
		if (s === undefined) {
			s = blobSha(read(p));
			shas.set(p, s);
		}
		return s;
	};
	const listShas = new Map<string, string>();
	const listShaOf = (key: string): string => {
		let s = listShas.get(key);
		if (s === undefined) {
			s = sha1([...tracked].filter(filterOf(JSON.parse(key))).join("\0"));
			listShas.set(key, s);
		}
		return s;
	};
	return { has: (p) => tracked.has(p), shaOf, listShaOf, literalOf };
}

function openTable(
	file: string,
	loaded: ReturnType<typeof load>,
	{ has, shaOf, listShaOf, literalOf }: Tree,
): { stores: ParseStores<string>; save: () => string | null } {
	const { strings, states } = loaded;
	const fresh = new Map<string, Map<string, Row>>();
	let changed = loaded.why !== null;

	let ids: Map<string, number> | undefined;
	const idOf = (text: string): number => {
		ids ??= new Map(strings.map((s, at) => [s, at]));
		let i = ids.get(text);
		if (i === undefined) {
			i = strings.push(text) - 1;
			ids.set(text, i);
		}
		return i;
	};
	const stringAt = (i: number): string =>
		entryAt(strings, i, "derive cache string");

	const unchanged = new Map<number, boolean>();
	const isUnchanged = (i: number): boolean => {
		let same = unchanged.get(i);
		if (same === undefined) {
			const p = stringAt(i);
			same = has(p) && shaOf(p) === states[i];
			unchanged.set(i, same);
		}
		return same;
	};
	const isTracked = (i: number): boolean => has(stringAt(i));
	const literalAt = (i: number): string | null =>
		i === NO_LITERAL ? null : stringAt(i);
	const holds = (row: Row): boolean =>
		row.files.every(isUnchanged) &&
		row.checks[0].every(isTracked) &&
		!row.checks[1].some(isTracked) &&
		row.lists.every(([key, s]) => listShaOf(stringAt(key)) === s) &&
		row.literals.every(
			([module, name, literal]) =>
				isUnchanged(module) ||
				(isTracked(module) &&
					literalOf(stringAt(module), stringAt(name)) === literalAt(literal)),
		);

	const found = (at: number[], isThere: boolean): [string, boolean][] =>
		at.map((i) => [stringAt(i), isThere]);
	const frameOf = (row: Row): Frame => ({
		files: new Set(row.files.map(stringAt)),
		has: new Map([
			...found(row.files, true),
			...found(row.checks[0], true),
			...found(row.checks[1], false),
		]),
		lists: new Map(
			row.lists.map(([key]) => [
				stringAt(key),
				listSpec(JSON.parse(stringAt(key))),
			]),
		),
		literals: new Map(
			row.literals.map(([m, n, literal]) => {
				const [module, name] = [stringAt(m), stringAt(n)];
				return [
					`${module}\0${name}`,
					{ module, name, value: literalAt(literal) },
				];
			}),
		),
		warnings: new Set(row.warnings.map(stringAt)),
	});
	const entryOf = (row: Row): Entry<Lists> => ({
		value: row.value.map((v) => v.map(stringAt)),
		warnings: row.warnings.map(stringAt),
		frame: () => frameOf(row),
	});
	const rowOf = (value: Lists, frame: Frame): Row => {
		const answered = (want: boolean) =>
			[...frame.has].flatMap(([p, answer]) =>
				answer === want && !frame.files.has(p) ? [idOf(p)] : [],
			);
		return {
			value: value.map((v) => v.map(idOf)),
			files: [...frame.files].map(idOf),
			checks: [answered(true), answered(false)],
			warnings: [...frame.warnings].map(idOf),
			lists: [...frame.lists.keys()].map((k) => [idOf(k), listShaOf(k)]),
			literals: [...frame.literals.values()].map((l) => [
				idOf(l.module),
				idOf(l.name),
				l.value === null ? NO_LITERAL : idOf(l.value),
			]),
		};
	};

	const storeOf = (kind: string): ParseStore => {
		const held = loaded.parses.get(kind);
		const rows = new Map<string, Row>();
		fresh.set(kind, rows);
		return {
			recall(p) {
				const row = held?.get(p);
				if (row === undefined || !holds(row)) return null;
				rows.set(p, row);
				return entryOf(row);
			},
			keep(p, value, frame) {
				changed = true;
				rows.set(p, rowOf(value, frame));
			},
		};
	};

	const hasDropped = () =>
		[...loaded.parses].some(
			([kind, rows]) => rows.size !== fresh.get(kind)?.size,
		);

	const save = () => {
		if (!changed && !hasDropped()) return null;
		try {
			writeFileAtomic(
				file,
				JSON.stringify(encode({ strings, parses: fresh }, shaOf)),
				{ mkdir: true },
			);
		} catch (err) {
			return `the derive cache at ${file} could not be written (${caught(err).message})`;
		}
		prune(path.dirname(file), path.basename(file));
		return null;
	};

	return { stores: { of: storeOf }, save };
}

export function openDeriveCache(
	root: string,
	{
		say,
		dir = readCacheDir(root),
		...given
	}: TreeReaders & {
		say: (line: string) => void;
		dir?: string | null | undefined;
	},
): { cache: ParseCache | null; save: () => void } {
	if (!dir) {
		say(`git names no common dir at ${root}, so this render parses every file`);
		return { cache: null, save: noop };
	}
	const tree = hashTree(given);
	let isToldCold = false;
	const open = ({ deriver, subdir, parsed }: Group) => {
		const file = path.join(dir, subdir, `${codeVersion(deriver)}.json`);
		const loaded = load(file);
		if (loaded.why && !isToldCold) {
			say(`${loaded.why}, so this render parses every ${parsed}`);
			isToldCold = true;
		}
		return { ...openTable(file, loaded, tree), parsed };
	};
	const steps = open(STEPS);
	const launches = open(LAUNCHES);
	const save = () => {
		for (const { save: saveTable, parsed } of [steps, launches]) {
			const why = saveTable();
			if (why === null) continue;
			say(`${why}, so the next render parses every ${parsed} again`);
			return;
		}
	};
	return { cache: { steps: steps.stores, launches: launches.stores }, save };
}
