#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	didNotRun,
	recordOrReturn,
	short,
} from "./lib/after-commit-notice-host.mts";
import { armedRows, runAfterCommit } from "./lib/after-commit-rows.mts";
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
import { signalStatus } from "./lib/signal-status.js";
import { sleepSync } from "./lib/sleep-sync.mts";
import { writeFd } from "./lib/write-fd.js";

const RUN_FILE = "wfc-after-commit.json";
const RUNNER_NAME = path.basename(import.meta.filename);
// guess, #6226
const NICENESS = 10;
// guess, #6226: a superseded run records its notice and exits well inside it
const SUPERSEDE_WAIT_MS = 10_000;
// guess, #6226
const SUPERSEDE_POLL_MS = 50;
const UNHEARD = { err: { write: () => true } };
const ARMED_TAG = "armed ";
const RAN_TAG = "ran ";

interface RunRecord {
	pid: number;
	commit: string;
}

interface Claimed {
	runFile: string;
	doneFile: string;
}

function readRun(file: string): RunRecord | null {
	return orFallback(() => {
		const r = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		return typeof r?.pid === "number" && typeof r.commit === "string"
			? { pid: r.pid, commit: r.commit }
			: null;
	}, null);
}

function isRunner(pid: number): boolean {
	const cmdline = readText(`/proc/${pid}/cmdline`);
	return cmdline.state === "read" && cmdline.data.includes(RUNNER_NAME);
}

// #6251
const signalGroup = (pid: number, signal: NodeJS.Signals): void => {
	if (!orFallback(() => process.kill(-pid, signal), false))
		ignoreFailure(() => process.kill(pid, signal));
};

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

const unrunOf = (armed: string[], finished: Set<string>): string[] =>
	armed.filter((id) => !finished.has(id));

function unrunIn(progress: string): string[] {
	const lines = progress.split("\n");
	const tagged = (tag: string) =>
		lines.filter((l) => l.startsWith(tag)).map((l) => l.slice(tag.length));
	return unrunOf(tagged(ARMED_TAG), new Set(tagged(RAN_TAG)));
}

const doneFileOf = (gitDir: string, pid: number): string =>
	path.join(gitDir, `${RUN_FILE}.${pid}.done`);

function endOlder(
	gitDir: string,
	older: RunRecord,
	commit: string,
	record: (text: string) => void,
): void {
	if (older.pid === process.pid) return;
	const stopped = stoppedOlder(older);
	const doneFile = doneFileOf(gitDir, older.pid);
	const done = readText(doneFile);
	if (done.state === "absent") return;
	record(
		didNotRun(
			older.commit,
			done.state === "read" ? unrunIn(done.data) : [],
			stopped
				? replacedBy(commit)
				: "it ended before it finished, killed from outside or stopped with the machine",
		),
	);
	ignoreFailure(() => fs.rmSync(doneFile));
}

function claimRun(
	{
		cwd,
		env,
		commit,
		armed,
	}: { cwd: string; env: NodeJS.ProcessEnv; commit: string; armed: string[] },
	record: (text: string) => void,
): Claimed | null {
	const gitDir = readHookGitDir(cwd, env);
	if (!gitDir) return null;
	const runFile = path.join(gitDir, RUN_FILE);
	const doneFile = doneFileOf(gitDir, process.pid);
	const older = readRun(runFile);
	fs.writeFileSync(doneFile, armed.map((id) => `${ARMED_TAG}${id}\n`).join(""));
	writeFileAtomic(runFile, JSON.stringify({ pid: process.pid, commit }));
	if (older) endOlder(gitDir, older, commit, record);
	return { runFile, doneFile };
}

async function runDetached({
	cwd,
	env,
	commit,
}: {
	cwd: string;
	env: NodeJS.ProcessEnv;
	commit: string;
}): Promise<void> {
	ignoreFailure(() => os.setPriority(NICENESS));
	const record = (text: string) => {
		const left = recordOrReturn(cwd, env, text);
		if (left) writeFd(2, `${left}\n`);
	};
	let armed: string[] = [];
	let claimed: Claimed | null = null;
	const supersededBy = () => {
		if (!claimed) return null;
		const now = readRun(claimed.runFile);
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
		const rows = armedRows({ cwd, env }, commit);
		armed = rows.map((r) => r.id);
		claimed = claimRun({ cwd, env, commit, armed }, record);
		const code = await runAfterCommit(
			{ cwd, env },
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
				stopped: (id) => stopped.add(id),
				ran: (id) => {
					ran.add(id);
					const doneFile = claimed?.doneFile;
					if (doneFile)
						ignoreFailure(() =>
							fs.appendFileSync(doneFile, `${RAN_TAG}${id}\n`),
						);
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
	} catch (e) {
		report();
		record(
			didNotRun(
				commit,
				unrunOf(armed, ran),
				`it threw: ${caught(e).message.split("\n")[0]}`,
			),
		);
	} finally {
		if (isolated) removeIsolated(toplevel, isolated, UNHEARD);
		const ours = claimed;
		if (ours) {
			ignoreFailure(() => fs.rmSync(ours.doneFile));
			if (readRun(ours.runFile)?.pid === process.pid)
				ignoreFailure(() => fs.rmSync(ours.runFile));
		}
	}
}

if (import.meta.main) {
	const {
		positionals: [commit = ""],
	} = parseOrExit(process.argv.slice(2), {
		usage: "usage: after-commit-run.mts <commit>",
		min: 1,
		max: 1,
	});
	runDetached({ cwd: process.cwd(), env: process.env, commit }).then(
		() => process.exit(0),
		(e) => {
			writeFd(2, `after-commit: the run threw: ${caught(e).message}\n`);
			process.exit(0);
		},
	);
}
