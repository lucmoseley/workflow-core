import { createRequire } from "node:module";
import path from "node:path";
import { SHORT_SHA } from "./git.js";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed } from "./git-ceiling.js";
import { relativeUnder } from "./is-under.mts";
import { asObject, isStringRecord, isStrings } from "./json-shape.mts";
import type { KeptOutput, KeptOutputs, ReplayHost } from "./kept-outputs.mts";
import {
	areConfirmedTogether,
	openKeptOutputs,
	payloadKey,
	readReplayHost,
	THIS_RUN,
} from "./kept-outputs.mts";
import { entryAt } from "./list-entry.mts";
import type { Cut, Entry, Payload } from "./replay-tree.mts";
import { TREE, withReplayTree } from "./replay-tree.mts";
import { isProgramPath } from "./test-kind.mts";

export class PayloadFault extends Error {
	readonly unfinished: boolean;

	constructor(
		message: string,
		options?: ErrorOptions & { unfinished?: boolean },
	) {
		super(message, options);
		this.unfinished = options?.unfinished ?? false;
	}
}

const SHAPE =
	"a row's payloads are a list of { name, argv, stdin, env?, files?, mask? }: argv runs from the tree's root, a leading node as node itself, and a shell's -c script runs at least one program path under the tree; $TREE and $STATE in stdin, env and files name the tree and the payload's own fresh state directory, which holds HOME, TMPDIR, CLAUDE_CONFIG_DIR and the files, a file opening on #! executable, as a WFC_GH stub needs; each mask regex blanks a per-call tag in stdout";
const shapeFault = (fault: string, options?: ErrorOptions) =>
	new PayloadFault(`${fault} (${SHAPE})`, options);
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

const require = createRequire(import.meta.url);
// workflow-core#7884
const shellParse = (): typeof import("./shell-parse.js") =>
	require("./shell-parse.js");
const shellWords = (): typeof import("./shell-words.js") =>
	require("./shell-words.js");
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

const entryPrograms = new WeakMap<unknown[], string[]>();

export function entryProgramsOf(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const known = entryPrograms.get(raw);
	if (known) return known;
	const programs = raw.flatMap((item) => {
		const payload = asObject(item);
		const argv = payload?.argv;
		if (!isStrings(argv)) return [];
		const env = isStringRecord(payload?.env) ? payload.env : {};
		return programsRun(argv, treeVars(env)).flatMap(programAt);
	});
	entryPrograms.set(raw, programs);
	return programs;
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

export interface ReplayRow {
	anchor: string;
	payloads: Payload[];
}

interface Outcome {
	exit: string;
	stdout: boolean;
	controls: Record<string, string>;
	told: string[];
}

export interface MovedPayload {
	name: string;
	was: Outcome;
	now: Outcome;
}

const CONTROL_FIELDS = ["decision", "continue"] as const;
const TOLD_FIELDS = ["reason", "systemMessage"] as const;

function hookFieldsOf(stdout: string): Pick<Outcome, "controls" | "told"> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return { controls: {}, told: [] };
	}
	const top = asObject(parsed);
	if (top === null) return { controls: {}, told: [] };
	const specific = asObject(top.hookSpecificOutput) ?? {};
	const controls: Record<string, string> = {};
	for (const field of CONTROL_FIELDS)
		if (field in top) controls[field] = JSON.stringify(top[field]);
	if ("permissionDecision" in specific)
		controls.permissionDecision = JSON.stringify(specific.permissionDecision);
	const told: string[] = TOLD_FIELDS.filter((f) => f in top);
	if ("additionalContext" in specific) told.push("additionalContext");
	return { controls, told };
}

function outcomeOf(output: string): Outcome {
	const cut = output.indexOf("\0");
	const exit = output.slice(0, cut).replace(/^exit /, "");
	const stdout = output.slice(cut + 1);
	return {
		exit,
		stdout: stdout.trim() !== "", // ruling:R8089-1
		...hookFieldsOf(stdout.trim()), // ruling:R8089-1
	};
}

export const outcomeText = (o: Outcome): string =>
	[
		`exit ${o.exit}`,
		o.stdout ? "stdout" : "no stdout",
		...Object.entries(o.controls).map(([k, v]) => `${k} ${v}`),
		...o.told.map((f) => `with ${f}`),
	].join(", ");

export const isRefusal = (o: Outcome): boolean =>
	o.exit !== "0" ||
	o.controls.decision === '"block"' ||
	o.controls.permissionDecision === '"deny"';

interface Settled {
	moved: Record<string, MovedPayload[]>;
	unreplayed: string[];
	passed: InstanceType<typeof CeilingPassed> | null;
}

function unfinishedFault(
	{ entry: { rel, payload }, result: r }: Cut,
	side: string,
): PayloadFault {
	const why = r.stderr.trim();
	return new PayloadFault(
		`${rel}'s payload ${payload.name} did not finish at ${side}: ${r.error ? r.error.message : `killed by ${r.signal}`}${why ? `: ${why}` : ""}`,
		{ unfinished: true },
	);
}

type RunSide = (
	at: string,
	side: string,
	picked: Entry[],
	keep?: (finished: Map<Entry, string>) => void,
) => Map<Entry, string>;

function withReplay<T>(
	root: string,
	{ searchPath, ceiling }: { searchPath: string; ceiling: GitCeiling },
	count: number,
	use: (runSide: RunSide) => T,
): T {
	return withReplayTree(root, { searchPath, ceiling }, (tree) =>
		use((at, side, picked, keep) => {
			const finished = new Map<Entry, string>();
			const run = (entries: Entry[]): Cut[] => {
				const ran = tree.runSide(at, side, entries);
				keep?.(ran.finished);
				for (const [entry, output] of ran.finished) finished.set(entry, output);
				return ran.cut;
			};
			const left = run(picked).flatMap(
				(killed) => (ceiling.msLeft() > 0 ? run([killed.entry]) : [killed]), // ruling:R8469-1
			);
			if (ceiling.msLeft() <= 0)
				throw new CeilingPassed(
					`the census replay passed its ceiling replaying ${count} payloads`,
				);
			const [cut] = left;
			if (cut) throw unfinishedFault(cut, side);
			return finished;
		}),
	);
}

const entriesOf = (rows: Record<string, ReplayRow>): Entry[] =>
	Object.entries(rows).flatMap(([rel, { anchor, payloads }]) =>
		payloads.map((payload) => ({
			rel,
			anchor,
			payload,
			key: payloadKey(rel, payload),
		})),
	);

interface Side {
	at: string;
	side: string;
	got: Map<Entry, KeptOutput>;
}

const forKeeping = (outputs: Map<Entry, string>): Map<string, KeptOutput> =>
	new Map(
		[...outputs].map(([{ key }, output]) => [key, { output, confirmedIn: [] }]),
	);

function readSide(
	runSide: RunSide,
	kept: KeptOutputs,
	{ at, side }: Omit<Side, "got">,
	picked: Entry[],
): Side {
	const got = new Map<Entry, KeptOutput>();
	const held = kept.read(at);
	const left: Entry[] = [];
	for (const entry of picked) {
		const known = held.get(entry.key);
		if (known) got.set(entry, known);
		else left.push(entry);
	}
	if (left.length > 0)
		for (const [entry, output] of runSide(at, side, left, (finished) =>
			kept.write(at, forKeeping(finished)),
		))
			got.set(entry, { output, confirmedIn: [] });
	return { at, side, got };
}

function heldFor({ got, side }: Side, entry: Entry): KeptOutput {
	const held = got.get(entry);
	if (held === undefined)
		throw new Error(
			`${entry.rel}'s payload ${entry.payload.name} has no output at ${side}`,
		);
	return held;
}

function runAgain(runSide: RunSide, ran: Side, doubted: Entry[]): Side {
	const left = doubted.filter(
		(entry) => !heldFor(ran, entry).confirmedIn.includes(THIS_RUN),
	);
	if (left.length === 0) return ran;
	const got = new Map(ran.got);
	for (const [entry, output] of runSide(ran.at, ran.side, left)) {
		const held = heldFor(ran, entry);
		const confirmedIn = held.output === output ? held.confirmedIn : [];
		got.set(entry, { output, confirmedIn: [...confirmedIn, THIS_RUN] });
	}
	return { ...ran, got };
}

const isCutShort = (e: unknown) =>
	e instanceof CeilingPassed || (e instanceof PayloadFault && e.unfinished);

// workflow-core#8470
function confirmMoves(
	runSide: RunSide,
	kept: KeptOutputs,
	[a, b]: [Side, Side],
	picked: Entry[],
): [Side, Side] {
	const doubted = picked.filter((entry) => {
		const was = heldFor(a, entry);
		const now = heldFor(b, entry);
		return was.output !== now.output && !areConfirmedTogether(was, now);
	});
	if (doubted.length === 0) return [a, b];
	let again: [Side, Side];
	try {
		again = [runAgain(runSide, a, doubted), runAgain(runSide, b, doubted)];
	} catch (e) {
		if (isCutShort(e)) return [a, b];
		throw e;
	}
	const isSteady = (entry: Entry) =>
		heldFor(again[0], entry).output === heldFor(a, entry).output &&
		heldFor(again[1], entry).output === heldFor(b, entry).output;
	for (const side of again)
		kept.write(
			side.at,
			new Map(
				doubted.map((entry) => [
					entry.key,
					isSteady(entry) ? heldFor(side, entry) : null,
				]),
			),
		);
	return again;
}

// workflow-core#7795
export function replaySettled(
	root: string,
	{ sha, rev }: { sha: string; rev: string },
	rows: Record<string, ReplayRow>,
	{ ceiling, ...on }: { ceiling: GitCeiling; host?: ReplayHost },
): Settled {
	const entries = entriesOf(rows);
	if (entries.length === 0) return { moved: {}, unreplayed: [], passed: null };
	const moved: Record<string, MovedPayload[]> = {};
	const anchors = [...new Set(entries.map((e) => e.anchor))];
	const host = on.host ?? readReplayHost(root);
	const kept = openKeptOutputs(root, host); // ruling:R8469-1
	let firstUnreplayed = 0;
	try {
		return withReplay(
			root,
			{ searchPath: host.path, ceiling },
			entries.length,
			(runSide) => {
				const after = readSide(runSide, kept, { at: sha, side: rev }, entries);
				for (const anchor of anchors) {
					const picked = entries.filter((e) => e.anchor === anchor);
					const side = `its anchor ${anchor.slice(0, SHORT_SHA)}`;
					const read = readSide(runSide, kept, { at: anchor, side }, picked);
					const [now, was] = confirmMoves(runSide, kept, [after, read], picked);
					for (const entry of picked) {
						const wasOutput = heldFor(was, entry).output;
						const nowOutput = heldFor(now, entry).output;
						if (wasOutput !== nowOutput)
							moved[entry.rel] = [
								...(moved[entry.rel] ?? []),
								{
									name: entry.payload.name,
									was: outcomeOf(wasOutput),
									now: outcomeOf(nowOutput),
								},
							];
					}
					firstUnreplayed += 1;
				}
				return { moved, unreplayed: [], passed: null };
			},
		);
	} catch (e) {
		if (!(e instanceof CeilingPassed)) throw e;
		const cut = anchors.slice(firstUnreplayed);
		const rels = entries
			.filter((x) => cut.includes(x.anchor))
			.map((x) => x.rel);
		return { moved, unreplayed: [...new Set(rels)], passed: e };
	}
}

interface Varying {
	payload: string;
	where: string;
	first: string;
	second: string;
}

// guess, workflow-core#7980: enough stdout either side of the first difference to show the varying token
const VARYING_CONTEXT = 40;

function firstDifference(a: string, b: string): number {
	let i = 0;
	while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i))
		i += 1;
	return i;
}

// workflow-core#7980
export function replayTwice(
	root: string,
	{ sha, rev }: { sha: string; rev: string },
	rows: Record<string, Payload[]>,
	{ ceiling }: { ceiling: GitCeiling },
): Record<string, Varying> {
	const entries = entriesOf(
		Object.fromEntries(
			Object.entries(rows).map(([rel, payloads]) => [
				rel,
				{ anchor: sha, payloads },
			]),
		),
	);
	if (entries.length === 0) return {};
	const hosted = { searchPath: readReplayHost(root).path, ceiling };
	return withReplay(root, hosted, 2 * entries.length, (runSide) => {
		const first = runSide(sha, rev, entries);
		const second = runSide(sha, rev, entries);
		const varying: Record<string, Varying> = {};
		for (const entry of entries) {
			const a = first.get(entry) ?? "";
			const b = second.get(entry) ?? "";
			if (a === b || entry.rel in varying) continue;
			const at = firstDifference(a, b);
			const stdoutFrom = a.indexOf("\0") + 1;
			const where =
				at < stdoutFrom
					? "its exit status"
					: `stdout byte ${Buffer.byteLength(a.slice(stdoutFrom, at))}`;
			const clip = (text: string) =>
				text
					.slice(Math.max(0, at - VARYING_CONTEXT / 2), at + VARYING_CONTEXT)
					.replace("\0", " ");
			varying[entry.rel] = {
				payload: entry.payload.name,
				where,
				first: clip(a),
				second: clip(b),
			};
		}
		return varying;
	});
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
