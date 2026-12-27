#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	didNotRun,
	dropLedger,
	noteClaimed,
	noted,
	notePid,
	noteRan,
	noteReported,
	readArmed,
	short,
	takeLeftover,
	unrunOf,
} from "./lib/after-commit-ledger.mts";
import { recordOrReturn } from "./lib/after-commit-notice-host.mts";
import { rowsNamed, runAfterCommit } from "./lib/after-commit-rows.mts";
import { pidAlive } from "./lib/arbiter-proc.js";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { caught, ignoreFailure, orFallback } from "./lib/caught.js";
import { parseOrExit } from "./lib/cli-args.js";
import { readText } from "./lib/file-read.js";
import { readTopLevel } from "./lib/git-tree.js";
import { catchSignals, readHookGitDir } from "./lib/hook-entry.js";
import {
	createIsolated,
	removeIsolated,
	sweepIsolated,
} from "./lib/isolated-worktree.js";
import { asObject } from "./lib/json-shape.mts";
import { BACKGROUND_ENV } from "./lib/queue-exit-log.js";
import { coreRoot, readSharesCoreRepo } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { signalStatus } from "./lib/signal-status.js";
import { sleepSync } from "./lib/sleep-sync.mts";
import { writeFd } from "./lib/write-fd.js";

const RUN_FILE = "wfc-after-commit.json";
// guess, workflow-core#6226
const NICENESS = 10;
// guess, workflow-core#6226: a superseded run records its notice and exits well inside it
const SUPERSEDE_WAIT_MS = 10_000;
// guess, workflow-core#6226
const SUPERSEDE_POLL_MS = 50;
const RUNNER_NAME = path.basename(import.meta.filename);
const UNHEARD = { err: { write: () => true } };
const toLog = (what: string) => writeFd(2, `after-commit: ${what}\n`);

interface RunRecord {
	pid: number;
	commit: string;
	ledger: string;
}

function readRun(file: string): RunRecord | null {
	return orFallback(() => {
		const r = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		return typeof r?.pid === "number" &&
			typeof r.commit === "string" &&
			typeof r.ledger === "string"
			? { pid: r.pid, commit: r.commit, ledger: r.ledger }
			: null;
	}, null);
}

// workflow-core#6251
const signalGroup = (pid: number, signal: NodeJS.Signals): void => {
	if (!orFallback(() => process.kill(-pid, signal), false))
		ignoreFailure(() => process.kill(pid, signal));
};

function isRunner(pid: number): boolean {
	const cmdline = readText(`/proc/${pid}/cmdline`);
	return cmdline.state === "read" && cmdline.data.includes(RUNNER_NAME);
}

function stoppedOlder(older: RunRecord): boolean {
	if (!isRunner(older.pid)) return false;
	signalGroup(older.pid, "SIGTERM");
	const until = Date.now() + SUPERSEDE_WAIT_MS;
	while (pidAlive(older.pid) && Date.now() < until)
		sleepSync(SUPERSEDE_POLL_MS);
	if (pidAlive(older.pid)) signalGroup(older.pid, "SIGKILL");
	return true;
}

const replacedBy = (newer: string): string =>
	`the run for the newer commit ${short(newer)} replaced it`;

function threw(e: unknown, newer: string | null): string {
	const why = `it threw: ${caught(e).message.split("\n")[0]}`;
	return newer ? `${replacedBy(newer)}, and then ${why}` : why;
}

type RecordAs = (sid: string | null, text: string) => void;

function endOlder(older: RunRecord, commit: string, recordAs: RecordAs): void {
	if (older.pid === process.pid) return;
	const stopped = stoppedOlder(older);
	const left = takeLeftover(
		older.ledger,
		stopped ? replacedBy(commit) : undefined,
	);
	if (left) recordAs(left.sid, left.text);
}

interface RunArgs {
	cwd: string;
	env: NodeJS.ProcessEnv;
	commit: string;
	ledger: string;
}

function claimRun(
	{ cwd, env, commit, ledger }: RunArgs,
	recordAs: RecordAs,
): string | null {
	noteClaimed(ledger);
	const gitDir = readHookGitDir(cwd, env);
	if (!gitDir) return null;
	const runFile = path.join(gitDir, RUN_FILE);
	const older = readRun(runFile);
	writeFileAtomic(
		runFile,
		JSON.stringify({ pid: process.pid, commit, ledger }),
	);
	if (older) endOlder(older, commit, recordAs);
	return runFile;
}

async function runDetached({
	cwd,
	env,
	commit,
	ledger,
}: RunArgs): Promise<void> {
	noted(toLog, "pid", () => notePid(ledger, process.pid));
	ignoreFailure(() => os.setPriority(NICENESS));
	const recordAs: RecordAs = (sid, text) => {
		const left = recordOrReturn(
			cwd,
			{ ...env, CLAUDE_CODE_SESSION_ID: sid ?? "" },
			text,
		);
		if (left) writeFd(2, `${left}\n`);
	};
	const record = (text: string) => recordAs(fromEnv(env), text);
	let armed: string[] = [];
	let claimed: string | null = null;
	const supersededBy = () => {
		if (!claimed) return null;
		const now = readRun(claimed);
		return now && now.pid !== process.pid ? now.commit : null;
	};
	let isolated: string | null = null;
	const toplevel = readTopLevel(cwd) ?? cwd;
	const committedTree = () => {
		if (isolated) return isolated;
		sweepIsolated(toplevel, UNHEARD);
		const made = createIsolated(toplevel, {
			tree: `${commit}^{tree}`,
			...UNHEARD,
		});
		if (made.dir === null) throw new Error(made.error);
		isolated = made.dir;
		return isolated;
	};
	const ran = new Set<string>();
	const stopped = new Set<string>();
	let said = "";
	const report = () => {
		if (said.trim())
			record(`After-commit report on ${short(commit)}:\n${said}`);
	};
	const signalled = catchSignals();
	try {
		armed = readArmed(ledger);
		const rows = rowsNamed(armed);
		claimed = claimRun({ cwd, env, commit, ledger }, recordAs);
		// workflow-core#6289
		const selfHosted = readSharesCoreRepo(coreRoot(env), cwd, env);
		const code = await runAfterCommit(
			{ cwd, env: { ...env, [BACKGROUND_ENV]: "1" } },
			{
				commit,
				rows,
				write: (_fd, text) => {
					said += text;
				},
				interrupted: async () => {
					const sig = await signalled();
					if (sig !== null) return sig;
					return supersededBy() === null ? null : signalStatus("SIGTERM");
				},
				committedTree,
				...(selfHosted && { committedCode: committedTree }),
				stopped: (id) => stopped.add(id),
				ran: (id) => {
					ran.add(id);
					noted(toLog, `${id} ran`, () => noteRan(ledger, id));
				},
			},
		);
		report();
		const unrun = unrunOf(armed, ran);
		if (unrun.length > 0) {
			const newer = supersededBy();
			let why = "a step threw, as the report above says";
			if (newer) why = replacedBy(newer);
			else if (code !== 0) why = `a signal stopped it (exit ${code})`;
			else if (stopped.size > 0)
				why = `a signal stopped ${[...stopped].join(", ")}'s own process`;
			record(didNotRun(commit, unrun, why));
		}
		noted(toLog, "report", () => noteReported(ledger));
	} catch (e) {
		report();
		record(didNotRun(commit, unrunOf(armed, ran), threw(e, supersededBy())));
		noted(toLog, "report", () => noteReported(ledger));
	} finally {
		dropLedger(ledger);
		if (isolated) removeIsolated(toplevel, isolated, UNHEARD);
		const ours = claimed;
		if (ours && readRun(ours)?.pid === process.pid)
			ignoreFailure(() => fs.rmSync(ours));
	}
}

if (import.meta.main) {
	const {
		positionals: [commit = "", ledger = ""],
	} = parseOrExit(process.argv.slice(2), {
		usage: "usage: after-commit-run.mts <commit> <ledger>",
		min: 2,
		max: 2,
	});
	runDetached({ cwd: process.cwd(), env: process.env, commit, ledger }).then(
		() => process.exit(0),
		(e) => {
			writeFd(2, `after-commit: the run threw: ${caught(e).message}\n`);
			process.exit(0);
		},
	);
}
