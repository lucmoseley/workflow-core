import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pidAlive } from "./arbiter-proc.js";
import { ignoreFailure } from "./caught.js";
import type { GitCeiling } from "./git-ceiling.js";
import { entryAt } from "./list-entry.mts";
import { escapeRe, requiredGroup } from "./regex-group.mts";
import type { Job, JobResult } from "./spawn-all.js";
import { spawnAllSync } from "./spawn-all.js";

export interface Payload {
	name: string;
	argv: [string, ...string[]];
	stdin: unknown;
	env?: Record<string, string>;
	files?: Record<string, string>;
	mask?: RegExp[];
}

// guess, workflow-core#7020: the 10s most hook entries in hooks/hooks.json carry
const PAYLOAD_TIMEOUT_MS = 10_000;
const LEFTOVER_PREFIX = "census-replay-";
// measured, workflow-core#8470: /proc/sys/kernel/pid_max reads 4194304 here, and one width gives every replay's paths one length
const PID_WIDTH = 7;
const LEFTOVER_NAME = new RegExp(`^${escapeRe(LEFTOVER_PREFIX)}(\\d+)-`);

const NODE = "node";
export const TREE = "$TREE";
const STATE = "$STATE";
const SCRATCH = "$SCRATCH";

interface Place {
	scratch: string;
	tree: string;
	state: string;
}

const fill = (text: string, { tree, state }: Place): string =>
	text.replaceAll(TREE, tree).replaceAll(STATE, state);

const unfill = (text: string, { scratch, tree, state }: Place): string =>
	text
		.replaceAll(state, STATE)
		.replaceAll(tree, TREE)
		.replaceAll(path.basename(scratch), SCRATCH);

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

function buildJob(
	payload: Payload,
	at: Place,
	{ searchPath, timeoutMs }: { searchPath: string; timeoutMs: number },
): Job {
	const [head, ...args] = payload.argv;
	return {
		file: head === NODE ? process.execPath : head,
		args,
		cwd: at.tree,
		env: {
			PATH: searchPath,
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

const isUnfinished = (r: JobResult) =>
	r.error !== undefined || r.signal !== null;

function outputOf({ payload }: Entry, r: JobResult, at: Place): string {
	const stdout = (payload.mask ?? []).reduce(
		(out, re) => out.replace(re, "<masked>"),
		r.stdout,
	);
	return `exit ${r.status}\0${unfill(stdout, at)}`;
}

export interface Entry {
	rel: string;
	anchor: string;
	payload: Payload;
	key: string;
}

export interface Cut {
	entry: Entry;
	result: JobResult;
}

interface SideRun {
	finished: Map<Entry, string>;
	cut: Cut[];
}

interface ReplayTree {
	runSide: (at: string, side: string, picked: Entry[]) => SideRun;
}

interface Host {
	searchPath: string;
	ceiling: GitCeiling;
}

// guess, workflow-core#8470: enough of a payload's key to tell a census's 113 payloads apart
const STATE_NAME_HEX = 12;

export function withReplayTree<T>(
	root: string,
	{ searchPath, ceiling }: Host,
	use: (replay: ReplayTree) => T,
): T {
	let scratch: string | undefined;
	let tree: string | undefined;
	const git = (args: string[], what: string) =>
		String(
			ceiling.git(
				args,
				{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
				what,
			),
		);
	const openTree = () => {
		if (scratch !== undefined && tree !== undefined) return { scratch, tree };
		ignoreFailure(sweepLeftovers);
		const pid = String(process.pid).padStart(PID_WIDTH, "0");
		scratch = fs.mkdtempSync(
			path.join(os.tmpdir(), `${LEFTOVER_PREFIX}${pid}-`),
		);
		const at = path.join(scratch, "tree");
		buildTree(root, at, git);
		tree = at;
		return { scratch, tree };
	};
	const checkOut = (at: string, side: string) => {
		const opened = openTree();
		git(
			[
				"-C",
				opened.tree,
				"-c",
				"core.logAllRefUpdates=false",
				"checkout",
				"--detach",
				"--quiet",
				at,
			],
			`git checkout ${side}`,
		);
		git(
			["-C", opened.tree, "clean", "-ffdxq", "-e", "/node_modules"],
			"git clean",
		);
		const states = path.join(opened.scratch, "state");
		fs.rmSync(states, { recursive: true, force: true });
		return ({ key }: Entry): Place => ({
			...opened,
			state: path.join(states, key.slice(0, STATE_NAME_HEX)),
		});
	};
	const runJobs = (picked: Entry[], placeOf: (entry: Entry) => Place) => {
		const timeoutMs = Math.max(
			1,
			Math.min(PAYLOAD_TIMEOUT_MS, ceiling.msLeft()),
		);
		const jobs = picked.map((entry) => {
			const place = placeOf(entry);
			writePayloadState(entry.payload, place);
			return buildJob(entry.payload, place, { searchPath, timeoutMs });
		});
		const results = spawnAllSync(jobs);
		return picked.map((entry, i) => ({
			entry,
			result: entryAt(results, i, "replay result"),
		}));
	};
	const runSide: ReplayTree["runSide"] = (at, side, picked) => {
		const placeOf = checkOut(at, side);
		const ran = runJobs(picked, placeOf);
		const finished = new Map(
			ran
				.filter(({ result }) => !isUnfinished(result))
				.map(({ entry, result }) => [
					entry,
					outputOf(entry, result, placeOf(entry)),
				]),
		);
		return { finished, cut: ran.filter(({ result }) => isUnfinished(result)) }; // ruling:R8469-1
	};
	try {
		return use({ runSide });
	} finally {
		if (scratch !== undefined)
			fs.rmSync(scratch, { recursive: true, force: true });
	}
}

function buildTree(
	root: string,
	tree: string,
	git: (args: string[], what: string) => string,
): void {
	const objects = git(
		[
			"-C",
			root,
			"rev-parse",
			"--path-format=absolute",
			"--git-path",
			"objects",
		],
		"git rev-parse --git-path objects",
	).trim();
	git(["init", "--quiet", tree], "git init");
	fs.writeFileSync(
		path.join(tree, ".git/objects/info/alternates"),
		`${objects}\n`,
	);
	const modules = path.join(root, "node_modules");
	if (fs.existsSync(modules))
		fs.symlinkSync(modules, path.join(tree, "node_modules"));
}
