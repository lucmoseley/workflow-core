import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pidAlive } from "./arbiter-proc.js";
import { sweepDeadAsides, writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import type { ListFilter } from "./derive-ledger.mts";
import { listSpec, newFrame } from "./derive-ledger.mts";
import { readText } from "./file-read.js";
import { GIT_TIMEOUT_MS, gitCommonDir } from "./git.js";
import { objectOrThrow } from "./json-shape.mts";
import { entryAt } from "./list-entry.mts";
import { loadedSources } from "./loaded-graph.mts";
import { coreRoot } from "./script-path.js";
import type { DeriveCache } from "./test-read-edges.js";

const FORMAT = 1;

// guess, workflow-core#6740: one version file per deriver code change; four cover worktrees on neighbouring bases
const KEPT_VERSIONS = 4;

// guess, workflow-core#7922: 64 bits of the digest name a version file with no collision among the few kept
const VERSION_HEX_CHARS = 16;

const DERIVER = path.join(import.meta.dirname, "test-read-edges.js");

type PathState = string | 0 | 1;
interface Entry {
	found: string[];
	depths: [string, number][];
	reads: string[];
	checks: string[];
	warnings: string[];
	lists: [string, string][];
}
interface Row {
	found: number[];
	depths: [number, number][];
	reads: number[];
	checks: number[];
	warnings: string[];
	lists: [string, string][];
}

const sha1 = (text: string): string =>
	crypto.createHash("sha1").update(text).digest("hex");

const blobSha = (content: string): string =>
	sha1(`blob ${Buffer.byteLength(content, "utf8")}\0${content}`);

let version: string | undefined;

function codeVersion(): string {
	if (version !== undefined) return version;
	const loaded = loadedSources([import.meta.filename, DERIVER], coreRoot());
	if (!loaded.has(path.relative(coreRoot(), DERIVER)))
		throw new Error("derive cache: the deriver's module graph is not loaded");
	const hash = crypto.createHash("sha1").update(`format ${FORMAT}\n`);
	for (const [rel, source] of [...loaded].sort(([x], [y]) => (x < y ? -1 : 1)))
		hash.update(`${rel}\0${source}\0`);
	version = hash.digest("hex").slice(0, VERSION_HEX_CHARS);
	return version;
}

function readCacheDir(root: string): string | null {
	const common = gitCommonDir(root, { timeout: GIT_TIMEOUT_MS });
	if (common === null) return null;
	return path.join(path.resolve(root, common), "workflow-core", "read-edges");
}

const packIds = (ids: number[]): string => {
	let last = 0;
	return [...ids]
		.sort((x, y) => x - y)
		.map((i) => {
			const step = i - last;
			last = i;
			return step.toString(36);
		})
		.join(",");
};

const unpackIds = (packed: string): number[] => {
	if (packed === "") return [];
	let last = 0;
	return packed.split(",").map((step) => {
		last += Number.parseInt(step, 36);
		return last;
	});
};

function asText(v: unknown, what: string): string {
	if (typeof v !== "string") throw new Error(`${what} is no string`);
	return v;
}

function list(v: unknown, what: string): unknown[] {
	if (!Array.isArray(v)) throw new Error(`${what} is no array`);
	return v;
}

function pathState(v: unknown): PathState {
	if (v === 0 || v === 1 || typeof v === "string") return v;
	throw new Error(`a path state reads ${JSON.stringify(v)}`);
}

function decode(raw: unknown): {
	paths: string[];
	states: PathState[];
	rows: Map<string, Row>;
} {
	const stored = objectOrThrow(raw, "its stored table");
	const paths = list(stored.paths, "its path table").map((p) =>
		asText(p, "a path"),
	);
	const states = list(stored.states, "its state table").map(pathState);
	const tests = objectOrThrow(stored.tests, "its tests map");
	if (paths.length !== states.length)
		throw new Error("its path and state tables differ in length");
	const known = (i: number): number => {
		if (!(i >= 0 && i < paths.length)) throw new Error(`no path at index ${i}`);
		return i;
	};
	const ids = (v: unknown, what: string): number[] =>
		unpackIds(asText(v, what)).map(known);
	const rows = new Map<string, Row>();
	for (const [t, row] of Object.entries(tests)) {
		const [found, depthIds, depthsAt, reads, checks, warnings, lists] = list(
			row,
			`${t}'s row`,
		);
		const at = asText(depthsAt, `${t}'s depths`)
			.split(",")
			.filter(Boolean)
			.map((d) => {
				const n = Number(d);
				if (!Number.isInteger(n)) throw new Error(`${t}'s depth reads ${d}`);
				return n;
			});
		const depthPaths = ids(depthIds, `${t}'s depth paths`);
		if (depthPaths.length !== at.length)
			throw new Error(`${t}'s depths do not pair with their paths`);
		const depths = depthPaths.flatMap((i, n): [number, number][] => {
			const d = at[n];
			return d === undefined ? [] : [[i, d]];
		});
		rows.set(t, {
			found: ids(found, `${t}'s readers`),
			depths,
			reads: ids(reads, `${t}'s reads`),
			checks: ids(checks, `${t}'s checks`),
			warnings: list(warnings, `${t}'s warnings`).map((w) =>
				asText(w, "a warning"),
			),
			lists: list(lists, `${t}'s listings`).map((l) => {
				const [key, sha] = list(l, "a listing");
				const text = asText(key, "a listing key");
				listSpec(JSON.parse(text));
				return [text, asText(sha, "a listing sha")] as [string, string];
			}),
		});
	}
	return { paths, states, rows };
}

function encode(
	entries: Map<string, Entry>,
	stateOf: (p: string) => PathState,
) {
	const all = new Set<string>();
	for (const e of entries.values()) {
		for (const p of e.found) all.add(p);
		for (const [p] of e.depths) all.add(p);
		for (const p of e.reads) all.add(p);
		for (const p of e.checks) all.add(p);
	}
	const paths = [...all].sort();
	const index = new Map(paths.map((p, i) => [p, i]));
	const id = (p: string): number => {
		const i = index.get(p);
		if (i === undefined)
			throw new Error(`derive cache: ${p} is in no path table`);
		return i;
	};
	const tests: Record<string, unknown[]> = {};
	for (const [t, e] of entries) {
		const depths = e.depths
			.map(([p, d]): [number, number] => [id(p), d])
			.sort(([x], [y]) => x - y);
		tests[t] = [
			packIds(e.found.map(id)),
			packIds(depths.map(([i]) => i)),
			depths.map(([, d]) => d).join(","),
			packIds(e.reads.map(id)),
			packIds(e.checks.map(id)),
			e.warnings,
			e.lists,
		];
	}
	return { paths, states: paths.map(stateOf), tests };
}

function load(file: string): {
	paths: string[];
	states: PathState[];
	rows: Map<string, Row>;
	why: string | null;
} {
	const none = { paths: [], states: [], rows: new Map() };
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

export function openDeriveCache(
	root: string,
	{
		tracked,
		read,
		filterOf,
		say,
		dir = readCacheDir(root),
	}: {
		tracked: Set<string>;
		read: (p: string) => string;
		filterOf: ListFilter;
		say: (line: string) => void;
		dir?: string | null | undefined;
	},
): { cache: DeriveCache; save: () => void } {
	const file = dir && path.join(dir, `${codeVersion()}.json`);
	const loaded: ReturnType<typeof load> = file
		? load(file)
		: {
				paths: [],
				states: [],
				rows: new Map(),
				why: `git names no common dir at ${root}`,
			};
	if (loaded.why) say(`${loaded.why}, so this render derives every test`);
	const { paths, states } = loaded;
	const fresh = new Map<string, Entry>();
	let changed = loaded.why !== null;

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

	const pathAt = (i: number): string => entryAt(paths, i, "derive cache path");
	const checked = new Int8Array(paths.length);
	const holdsAt = (i: number): boolean => {
		if (checked[i] === 0) {
			const p = pathAt(i);
			const state = states[i];
			const ok =
				typeof state === "string"
					? tracked.has(p) && shaOf(p) === state
					: tracked.has(p) === (state === 1);
			checked[i] = ok ? 1 : -1;
		}
		return checked[i] === 1;
	};
	const holds = (row: Row): boolean =>
		row.reads.every(holdsAt) &&
		row.checks.every(holdsAt) &&
		row.lists.every(([key, s]) => listShaOf(key) === s);

	const cache: DeriveCache = {
		recall(t) {
			const row = loaded.rows.get(t);
			if (row === undefined || !holds(row)) return null;
			const found = row.found.map(pathAt);
			const depths = row.depths.map(([i, d]): [string, number] => [
				pathAt(i),
				d,
			]);
			fresh.set(t, {
				found,
				depths,
				reads: row.reads.map(pathAt),
				checks: row.checks.map(pathAt),
				warnings: row.warnings,
				lists: row.lists,
			});
			return {
				found: new Set(found),
				depths: new Map(depths),
				sites: [],
				frame: { ...newFrame(), warnings: new Set(row.warnings) },
			};
		},
		keep(t, d) {
			changed = true;
			const { files, has, lists, warnings } = d.frame;
			fresh.set(t, {
				found: [...d.found],
				depths: [...d.depths],
				reads: [...files],
				checks: [...has.keys()].filter((p) => !files.has(p)),
				warnings: [...warnings],
				lists: [...lists.keys()].sort().map((k) => [k, listShaOf(k)]),
			});
		},
	};

	let readAny = new Set<string>();
	const stateOf = (p: string): PathState => {
		if (readAny.has(p)) return shaOf(p);
		return tracked.has(p) ? 1 : 0;
	};

	const save = () => {
		if (!dir || !file) return;
		if (!changed && fresh.size === loaded.rows.size) return;
		readAny = new Set([...fresh.values()].flatMap((e) => e.reads));
		try {
			writeFileAtomic(file, JSON.stringify(encode(fresh, stateOf)), {
				mkdir: true,
			});
		} catch (err) {
			say(
				`the derive cache at ${file} could not be written (${caught(err).message}), so the next render derives every test again`,
			);
			return;
		}
		prune(dir, path.basename(file));
	};

	return { cache, save };
}
