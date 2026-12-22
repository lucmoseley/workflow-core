import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { caught, ignoreFailure, orFallback } from "./caught.js";
import { gitRead } from "./dirty-tree.js";
import { readText } from "./file-read.js";
import { appendRow, ledgerFile, noteRow, ROW_NOTE_ENV } from "./run-ledger.js";
import { originFields } from "./run-origin.mts";
import { isLanderRun } from "./session-id.js";
import { unwrapArgv } from "./shell-parse.js";
import { statusSignal } from "./signal-status.js";
import { afterSlash, suiteLaunchKind } from "./suite-launch.js";
import { SUITE_NOT_RUN_EXIT } from "./suite-output.js";
import { endOfRunTreeIdentity } from "./tree-drift.js";

export type RunShape = "part" | "whole" | null;

export interface QueuedRun {
	argv: string[];
	launched: string[];
	shape: RunShape;
	wholeSlot: boolean;
	session: string | null;
	tree: string;
	root: string;
	wall: () => number;
	mono: () => number;
	say: (text: string) => unknown;
}

export interface QueuedRunRow {
	env: Record<string, string>;
	spawned: () => void;
	close: (status: number, ending?: { ceiling?: boolean }) => void;
}

const NO_HOST_PORTS = { runners: () => [], isWrapperScript: () => false };

function suiteOfWords(words: string[]): string | null {
	if (suiteLaunchKind(words, NO_HOST_PORTS)?.kind === "npm-py") return "pytest";
	const program = afterSlash(words[0] ?? "");
	if (program === "pytest" || program === "py.test") return "pytest";
	if (program === "node" && words.includes("--test")) return "node-test";
	const module = words[words.indexOf("-m") + 1];
	return /^python[0-9.]*$/.test(program) &&
		(module === "pytest" || module === "unittest")
		? module
		: null;
}

function suiteOf(words: string[]): string {
	const suites = new Set(
		unwrapArgv(words).flatMap(({ words: inner }) => suiteOfWords(inner) ?? []),
	);
	const [only] = suites;
	return suites.size === 1 && only ? only : "other";
}

type RowKind = "pytest" | "named" | "bare" | "lander" | "full";

function kindOf(suite: string, shape: RunShape, lander: boolean): RowKind {
	if (suite === "pytest") return "pytest";
	if (shape === "part") return "named";
	if (shape === null) return "bare";
	return lander ? "lander" : "full";
}

function verdictOf(
	status: number,
	ceiling: boolean,
): "killed" | "green" | "red" {
	if (ceiling || statusSignal(status) !== null) return "killed";
	return status === 0 ? "green" : "red";
}

function makeNote(say: QueuedRun["say"]): string | null {
	try {
		return path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "wfc-run-row-")),
			"rows",
		);
	} catch (e) {
		say(
			`no note file would make (${caught(e).message}), so a runner that logs its own run will show twice in the run ledger`,
		);
		return null;
	}
}

function takeNote(note: string | null, ledger: string): boolean {
	if (note === null) return false;
	const got = readText(note);
	ignoreFailure(() =>
		fs.rmSync(path.dirname(note), { recursive: true, force: true }),
	);
	return got.state === "read" && got.data.split("\n").includes(ledger);
}

export function openRunRow(run: QueuedRun): QueuedRunRow {
	const { root } = run;
	const note = makeNote(run.say);
	let start: { wall: number; mono: number } | null = null;
	return {
		env: note === null ? {} : { [ROW_NOTE_ENV]: note },
		spawned: () => {
			start = { wall: run.wall(), mono: run.mono() };
		},
		close: (status, { ceiling = false } = {}) => {
			const ledger = ledgerFile(root);
			if (takeNote(note, ledger)) return noteRow(ledger);
			const started = start;
			if (started === null || status === SUITE_NOT_RUN_EXIT) return;
			const durationMs = run.mono() - started.mono;
			const at = new Date(run.wall()).toISOString();
			const suite = suiteOf(run.launched);
			const lander = isLanderRun();
			const landed = orFallback(
				() =>
					appendRow(root, {
						startedAt: new Date(started.wall).toISOString(),
						at,
						durationMs,
						kind: kindOf(suite, run.shape, lander),
						verdict: verdictOf(status, ceiling),
						suite,
						session: run.session,
						lander,
						sha: gitRead(["rev-parse", "HEAD"], run.tree)?.trim() || "unknown",
						treeAtEnd: endOfRunTreeIdentity(run.tree),
						argv: run.argv,
						wholeSlot: run.wholeSlot,
						...originFields(),
						repo: path.basename(root),
					}),
				false,
			);
			if (!landed)
				run.say(
					`this run was not recorded on ${ledger}, so the test-time measures will miss it`,
				);
		},
	};
}
