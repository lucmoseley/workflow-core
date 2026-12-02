import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { ignoreFailure, orFallback } from "./caught.js";
import { readText } from "./file-read.js";
import { gitCommonDir } from "./git.js";
import { readRegistrations } from "./git-file.js";
import { asObject } from "./json-shape.mts";

export const RUN_FILE = "wfc-after-commit.json";
const RUNNER_NAME = "after-commit-run.mts";
export const TYPECHECK_ROW = "typecheck";
export const ARMED_TAG = "armed ";
export const RAN_TAG = "ran ";
// guess, #6270: past the after-commit run's 48 s median (#6226), under the Stop hook's registered 75 s timeout
export const TYPECHECK_WAIT_MS = 60_000;

export interface RunRecord {
	pid: number;
	commit: string;
	session: string | null;
}

export function readRun(file: string): RunRecord | null {
	return orFallback(() => {
		const r = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		return typeof r?.pid === "number" && typeof r.commit === "string"
			? {
					pid: r.pid,
					commit: r.commit,
					session: typeof r.session === "string" ? r.session : null,
				}
			: null;
	}, null);
}

export function writeRun(file: string, record: RunRecord): void {
	writeFileAtomic(file, JSON.stringify(record));
}

export function isRunner(pid: number): boolean {
	const cmdline = readText(`/proc/${pid}/cmdline`);
	return cmdline.state === "read" && cmdline.data.includes(RUNNER_NAME);
}

export const doneFileOf = (gitDir: string, pid: number): string =>
	path.join(gitDir, `${RUN_FILE}.${pid}.done`);

export const pendingFileOf = (gitDir: string, pid: number): string =>
	path.join(gitDir, `${RUN_FILE}.${pid}.pending`);

export function dropPending(gitDir: string, pid: number): void {
	ignoreFailure(() => fs.rmSync(pendingFileOf(gitDir, pid)));
}

export const unrunOf = (armed: string[], finished: Set<string>): string[] =>
	armed.filter((id) => !finished.has(id));

export function unrunIn(progress: string): string[] {
	const lines = progress.split("\n");
	const tagged = (tag: string) =>
		lines.filter((l) => l.startsWith(tag)).map((l) => l.slice(tag.length));
	return unrunOf(tagged(ARMED_TAG), new Set(tagged(RAN_TAG)));
}

export function readGitDirs(root: string): string[] {
	const common = gitCommonDir(root);
	if (!common) return [];
	return [common, ...orFallback(() => readRegistrations(common), [])];
}

function readPendingFiles(gitDir: string): string[] {
	return orFallback(() => fs.readdirSync(gitDir), [] as string[])
		.filter(
			(name) => name.startsWith(`${RUN_FILE}.`) && name.endsWith(".pending"),
		)
		.map((name) => path.join(gitDir, name));
}

const isLivePending = (pending: RunRecord | null): pending is RunRecord =>
	pending !== null && isRunner(pending.pid);

export function sweepDeadPending(gitDirs: string[]): void {
	for (const file of gitDirs.flatMap(readPendingFiles))
		if (!isLivePending(readRun(file))) ignoreFailure(() => fs.rmSync(file));
}

function readPending(gitDir: string): RunRecord[] {
	return readPendingFiles(gitDir).map(readRun).filter(isLivePending);
}

function isTypecheckUnran(gitDir: string, pid: number): boolean {
	const done = readText(doneFileOf(gitDir, pid));
	return done.state === "read" && unrunIn(done.data).includes(TYPECHECK_ROW);
}

export function readOwnUnfinishedTypechecks(
	gitDirs: string[],
	sid: string,
): RunRecord[] {
	return gitDirs.flatMap((gitDir) => {
		const pending = readPending(gitDir);
		const run = readRun(path.join(gitDir, RUN_FILE));
		const claimed =
			run?.session === sid && isTypecheckUnran(gitDir, run.pid) ? [run] : [];
		const unclaimed = pending.filter(
			(p) => p.session === sid && p.pid !== run?.pid,
		);
		return [...claimed.filter((r) => isRunner(r.pid)), ...unclaimed];
	});
}
