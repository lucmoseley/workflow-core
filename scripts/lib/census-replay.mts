import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pidAlive } from "./arbiter-proc.js";
import { ignoreFailure } from "./caught.js";
import { SHORT_SHA } from "./git.js";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed } from "./git-ceiling.js";
import { relativeUnder } from "./is-under.mts";
import { asObject, isStringRecord, isStrings } from "./json-shape.mts";
import { entryAt } from "./list-entry.mts";
import { escapeRe, requiredGroup } from "./regex-group.mts";
import type { Job, JobResult } from "./spawn-all.js";
import { spawnAllSync } from "./spawn-all.js";
import { isProgramPath } from "./test-kind.mts";

export interface Payload {
	name: string;
	argv: [string, ...string[]];
	stdin: unknown;
	env?: Record<string, string>;
	files?: Record<string, string>;
	mask?: RegExp[];
}

export class PayloadFault extends Error {}

// guess, #7020: the 10s most hook entries in hooks/hooks.json carry
const PAYLOAD_TIMEOUT_MS = 10_000;
const SHAPE =
	"a row's payloads are a list of { name, argv, stdin, env?, files?, mask? }: argv runs from the tree's root, a leading node as node itself, and a sh or bash -c script names, after node, sh or bash, a program path under the tree, which a commit touching it replays; $TREE and $STATE in stdin, env and files name the tree and the payload's own fresh state directory, which holds HOME, TMPDIR, CLAUDE_CONFIG_DIR and the files, a file opening on #! executable, as a WFC_GH stub needs; each mask regex blanks a per-call tag in stdout";
const shapeFault = (fault: string, options?: ErrorOptions) =>
	new PayloadFault(`${fault} (${SHAPE})`, options);
const LEFTOVER_PREFIX = "census-replay-";
const LEFTOVER_NAME = new RegExp(`^${escapeRe(LEFTOVER_PREFIX)}(\\d+)-`);

function recordOf(
	value: unknown,
	where: string,
	field: string,
): Record<string, string> | undefined {
	if (value === undefined) return undefined;
	if (!isStringRecord(value))
		throw shapeFault(`${where} has ${field} of non-strings`);
	return value;
}

function argvOf(value: unknown, where: string): [string, ...string[]] {
	if (!isStrings(value) || value.length === 0)
		throw shapeFault(`${where} has no argv of strings`);
	return [entryAt(value, 0, "argv"), ...value.slice(1)];
}

function masksOf(raw: unknown, where: string): RegExp[] | undefined {
	if (raw === undefined) return undefined;
	if (!isStrings(raw))
		throw shapeFault(`${where} has a mask that is not a list of strings`);
	return raw.map((source) => {
		try {
			return new RegExp(source, "g");
		} catch (e) {
			throw shapeFault(`${where} has a mask that is no regex: ${source}`, {
				cause: e,
			});
		}
	});
}

const NODE = "node";
const require = createRequire(import.meta.url);
// #7884
const shellParse = (): typeof import("./shell-parse.js") =>
	require("./shell-parse.js");
const shellWords = (): typeof import("./shell-words.js") =>
	require("./shell-words.js");
const TREE = "$TREE";
const STATE = "$STATE";
const TREE_ROOT = "/census-replay-tree";

const isShell = (head: string) => {
	const { commandName, SHELLS } = shellWords();
	return SHELLS.includes(commandName(head));
};

function treeVars(env: Record<string, string>): Record<string, string> {
	const vars: Record<string, string> = { PWD: TREE_ROOT };
	for (const [name, value] of Object.entries(env))
		if (value === TREE) vars[name] = TREE_ROOT;
	return vars;
}

function programsRun(
	argv: readonly string[],
	vars: Record<string, string>,
): string[] {
	const [head, ...args] = argv;
	if (head === undefined) return [];
	const { commandName, programSource, shellStringAt } = shellWords();
	const name = commandName(head);
	const at = shellStringAt(name, args);
	const script = at === null ? undefined : args[at];
	if (script !== undefined) return scriptPrograms(script, vars);
	const source = programSource(name, args);
	if (source === null) return [head];
	return source.script === undefined ? [] : [source.script];
}

function scriptPrograms(script: string, vars: Record<string, string>) {
	const { parseCommand, TEXT_ONLY_PORTS, walkCommands } = shellParse();
	const { decodedWords } = shellWords();
	const programs: string[] = [];
	walkCommands(
		parseCommand(script, vars),
		({ words, spans, cwd }) => {
			for (const run of programsRun(decodedWords(words, spans), vars))
				programs.push(...treeRelative(run, cwd));
		},
		{ ...TEXT_ONLY_PORTS, cwd: TREE_ROOT },
	);
	return programs;
}

function treeRelative(run: string, cwd: string): string[] {
	if (path.posix.isAbsolute(run)) return [relativeUnder(TREE_ROOT, run) ?? run];
	return cwd === ""
		? []
		: [relativeUnder(TREE_ROOT, path.posix.resolve(cwd, run)) ?? run];
}

const programAt = (entry: string | undefined): string[] =>
	entry !== undefined &&
	isProgramPath(entry) &&
	!path.isAbsolute(entry) &&
	!entry.includes("$")
		? [path.posix.normalize(entry)]
		: [];

export function entryProgramsOf(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((item) => {
		const payload = asObject(item);
		const argv = payload?.argv;
		if (!isStrings(argv)) return [];
		const env = isStringRecord(payload?.env) ? payload.env : {};
		return programsRun(argv, treeVars(env)).flatMap(programAt);
	});
}

export function payloadsOf(rel: string, raw: unknown): Payload[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) throw shapeFault(`${rel}'s payloads is not a list`);
	const names = new Set<string>();
	return raw.map((item, i) => {
		const p = asObject(item);
		const at = `${rel}'s payload ${i + 1}`;
		if (p === null || typeof p.name !== "string" || p.name === "")
			throw shapeFault(`${at} has no name`);
		if (names.has(p.name)) throw shapeFault(`${at} repeats the name ${p.name}`);
		names.add(p.name);
		const where = `${at} (${p.name})`;
		const argv = argvOf(p.argv, where);
		if (isShell(argv[0]) && entryProgramsOf([p]).length === 0)
			throw shapeFault(`${where} runs a shell naming no program path`);
		if (!("stdin" in p)) throw shapeFault(`${where} has no stdin`);
		const env = recordOf(p.env, where, "an env");
		const files = recordOf(p.files, where, "files");
		const mask = masksOf(p.mask, where);
		return {
			name: p.name,
			argv,
			stdin: p.stdin,
			...(env && { env }),
			...(files && { files }),
			...(mask && { mask }),
		};
	});
}

interface Place {
	tree: string;
	state: string;
}

const fill = (text: string, { tree, state }: Place): string =>
	text.replaceAll(TREE, tree).replaceAll(STATE, state);

const fillAll = (
	record: Record<string, string> | undefined,
	at: Place,
): Record<string, string> =>
	Object.fromEntries(
		Object.entries(record ?? {}).map(([k, v]) => [k, fill(v, at)]),
	);

function writePayloadState(payload: Payload, at: Place): void {
	for (const sub of ["home", "tmp", "config"])
		fs.mkdirSync(path.join(at.state, sub), { recursive: true });
	for (const [rel, text] of Object.entries(fillAll(payload.files, at))) {
		const file = path.join(at.state, rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, text, {
			mode: text.startsWith("#!") ? 0o755 : 0o644,
		});
	}
}

function buildJob(payload: Payload, at: Place, timeoutMs: number): Job {
	const [head, ...args] = payload.argv;
	return {
		file: head === NODE ? process.execPath : head,
		args,
		cwd: at.tree,
		env: {
			PATH: process.env.PATH ?? "",
			HOME: path.join(at.state, "home"),
			TMPDIR: path.join(at.state, "tmp"),
			CLAUDE_CONFIG_DIR: path.join(at.state, "config"),
			CLAUDE_PROJECT_DIR: at.tree,
			CLAUDE_PLUGIN_ROOT: at.tree,
			...fillAll(payload.env, at),
		},
		input: fill(
			typeof payload.stdin === "string"
				? payload.stdin
				: JSON.stringify(payload.stdin),
			at,
		),
		timeoutMs,
	};
}

function sweepLeftovers(): void {
	const tmp = os.tmpdir();
	for (const base of fs.readdirSync(tmp)) {
		const m = LEFTOVER_NAME.exec(base);
		if (m && !pidAlive(Number(requiredGroup(m, 1, LEFTOVER_NAME))))
			fs.rmSync(path.join(tmp, base), { recursive: true, force: true });
	}
}

function outcomeOf(
	{ rel, payload }: Entry,
	r: JobResult,
	side: string,
): string {
	if (r.error || r.signal !== null) {
		const why = r.stderr.trim();
		throw new PayloadFault(
			`${rel}'s payload ${payload.name} did not finish at ${side}: ${r.error ? r.error.message : `killed by ${r.signal}`}${why ? `: ${why}` : ""}`,
		);
	}
	const stdout = (payload.mask ?? []).reduce(
		(out, re) => out.replace(re, "<masked>"),
		r.stdout,
	);
	return `exit ${r.status}\0${stdout}`;
}

export interface ReplayRow {
	anchor: string;
	payloads: Payload[];
}

interface Entry {
	rel: string;
	anchor: string;
	payload: Payload;
	index: number;
}

export function replayMoved(
	root: string,
	at: { sha: string; rev: string },
	rows: Record<string, ReplayRow>,
	{ ceiling }: { ceiling: GitCeiling },
): Record<string, string[]> {
	const { moved, passed } = replaySettled(root, at, rows, { ceiling });
	if (passed) throw passed;
	return moved;
}

export interface Settled {
	moved: Record<string, string[]>;
	unreplayed: string[];
	passed: InstanceType<typeof CeilingPassed> | null;
}

// #7795
export function replaySettled(
	root: string,
	{ sha, rev }: { sha: string; rev: string },
	rows: Record<string, ReplayRow>,
	{ ceiling }: { ceiling: GitCeiling },
): Settled {
	const entries: Entry[] = Object.entries(rows)
		.flatMap(([rel, { anchor, payloads }]) =>
			payloads.map((payload) => ({ rel, anchor, payload })),
		)
		.map((entry, index) => ({ ...entry, index }));
	if (entries.length === 0) return { moved: {}, unreplayed: [], passed: null };
	const git = (args: string[], what: string) =>
		String(
			ceiling.git(
				["-C", root, ...args],
				{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
				what,
			),
		);
	ignoreFailure(sweepLeftovers);
	const scratch = fs.mkdtempSync(
		path.join(os.tmpdir(), `${LEFTOVER_PREFIX}${process.pid}-`),
	);
	const tree = path.join(scratch, "tree");
	const moved: Record<string, string[]> = {};
	const anchors = [...new Set(entries.map((e) => e.anchor))];
	let firstUnreplayed = 0;
	try {
		git(
			["clone", "--quiet", "--shared", "--no-checkout", root, tree],
			"git clone --shared",
		);
		const modules = path.join(root, "node_modules");
		if (fs.existsSync(modules))
			fs.symlinkSync(modules, path.join(tree, "node_modules"));
		const runSide = (at: string, side: string, picked: Entry[]) => {
			git(
				["-C", tree, "checkout", "--detach", "--quiet", at],
				`git checkout ${side}`,
			);
			git(["-C", tree, "clean", "-ffdxq", "-e", "/node_modules"], "git clean");
			const stateRoot = path.join(scratch, "state");
			fs.rmSync(stateRoot, { recursive: true, force: true });
			const timeoutMs = Math.max(
				1,
				Math.min(PAYLOAD_TIMEOUT_MS, ceiling.msLeft()),
			);
			const jobs = picked.map((entry) => {
				const { payload } = entry;
				const place = {
					tree,
					state: path.join(stateRoot, String(entry.index)),
				};
				writePayloadState(payload, place);
				return buildJob(payload, place, timeoutMs);
			});
			const results = spawnAllSync(jobs);
			if (ceiling.msLeft() <= 0)
				throw new CeilingPassed(
					`the census replay passed its ceiling replaying ${entries.length} payloads`,
				);
			return new Map(
				picked.map((entry, i) => [
					entry,
					outcomeOf(entry, entryAt(results, i, "replay result"), side),
				]),
			);
		};
		const after = runSide(sha, rev, entries);
		for (const anchor of anchors) {
			const picked = entries.filter((e) => e.anchor === anchor);
			const before = runSide(
				anchor,
				`its anchor ${anchor.slice(0, SHORT_SHA)}`,
				picked,
			);
			for (const entry of picked)
				if (before.get(entry) !== after.get(entry))
					moved[entry.rel] = [...(moved[entry.rel] ?? []), entry.payload.name];
			firstUnreplayed += 1;
		}
		return { moved, unreplayed: [], passed: null };
	} catch (e) {
		if (!(e instanceof CeilingPassed)) throw e;
		const cut = anchors.slice(firstUnreplayed);
		const rels = entries
			.filter((x) => cut.includes(x.anchor))
			.map((x) => x.rel);
		return { moved, unreplayed: [...new Set(rels)], passed: e };
	} finally {
		fs.rmSync(scratch, { recursive: true, force: true });
	}
}

export function replayRowOf(
	rel: string,
	row: { anchoredAt?: string; payloads?: unknown },
): ReplayRow | null {
	if (!row.anchoredAt) return null;
	const payloads = payloadsOf(rel, row.payloads);
	return payloads.length > 0 ? { anchor: row.anchoredAt, payloads } : null;
}

export function splitPresent<T extends ReplayRow>(
	root: string,
	rows: Record<string, T>,
	ceiling: GitCeiling,
): { present: Record<string, T>; absent: Record<string, T> } {
	const wanted = [...new Set(Object.values(rows).map((r) => r.anchor))];
	if (wanted.length === 0) return { present: rows, absent: {} };
	const answers = String(
		ceiling.git(
			["-C", root, "cat-file", "--batch-check"],
			{
				encoding: "utf8",
				input: wanted.map((sha) => `${sha}^{commit}`).join("\n"),
				stdio: ["pipe", "pipe", "pipe"],
			},
			"git cat-file --batch-check",
		),
	).split("\n");
	const known = new Set(
		wanted.filter((_, i) => !/ missing$/.test(answers[i] ?? "")),
	);
	const present: Record<string, T> = {};
	const absent: Record<string, T> = {};
	for (const [rel, row] of Object.entries(rows))
		(known.has(row.anchor) ? present : absent)[rel] = row;
	return { present, absent };
}
