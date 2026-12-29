import fs from "node:fs";
import path from "node:path";
import { TIMEOUT_EXIT } from "./budget-exit.mts";
import { orFallback } from "./caught.js";
import { readText } from "./file-read.js";
import { makeHandedFile } from "./handed-file.mts";
import {
	appendRow,
	headSha,
	ledgerFile,
	noteRow,
	ROW_NOTE_ENV,
} from "./run-ledger.js";
import { originFields } from "./run-origin.mts";
import { isLanderRun } from "./session-id.js";
import { unwrapArgv } from "./shell-parse.js";
import { statusSignal } from "./signal-status.js";
import {
	NO_HOST_PORTS,
	type OtherSuite,
	otherSuiteOf,
	suiteLaunchKind,
} from "./suite-launch.js";
import { SUITE_NOT_RUN_EXIT } from "./suite-output.js";
import { endOfRunTreeIdentity } from "./tree-drift.js";

export type RunShape = "part" | "whole" | "unrecognised";

interface QueuedRun {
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
	stopped: () => void;
	close: (status: number, ending?: { ceiling?: boolean }) => void;
}

function suiteOfWords(words: string[]): OtherSuite | null {
	return suiteLaunchKind(words, NO_HOST_PORTS)?.kind === "npm-py"
		? "pytest"
		: otherSuiteOf(words, NO_HOST_PORTS.runners);
}

function suiteOf(words: string[]): OtherSuite {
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
	if (shape === "unrecognised") return "bare";
	return lander ? "lander" : "full";
}

function verdictOf(
	status: number,
	stopped: boolean,
): "killed" | "green" | "red" {
	if (stopped || status === TIMEOUT_EXIT || statusSignal(status) !== null)
		return "killed";
	return status === 0 ? "green" : "red";
}

export function openRunRow(run: QueuedRun): QueuedRunRow {
	const { root } = run;
	const note = makeHandedFile({
		envName: ROW_NOTE_ENV,
		name: "run-row",
		read: (file) => {
			const got = readText(file);
			return got.state === "read" ? got.data.split("\n") : [];
		},
		unmade: "a runner that logs its own run will show twice in the run ledger",
		say: run.say,
	});
	let start: { wall: number; mono: number } | null = null;
	let signalled = false;
	return {
		env: note.env,
		spawned: () => {
			start = { wall: run.wall(), mono: run.mono() };
		},
		stopped: () => {
			signalled = true;
		},
		close: (status, { ceiling = false } = {}) => {
			const noted = note.take();
			if (!fs.existsSync(path.join(root, ".git"))) {
				run.say(`${root} is no checkout, so this run is not logged`);
				return;
			}
			const ledger = ledgerFile(root);
			if (noted?.includes(ledger)) return noteRow(ledger);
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
						verdict: verdictOf(status, ceiling || (signalled && status !== 0)),
						suite,
						session: run.session,
						lander,
						sha: headSha(run.tree),
						treeAtEnd: endOfRunTreeIdentity(run.tree),
						argv: run.argv,
						wholeSlot: run.wholeSlot,
						...originFields(),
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
