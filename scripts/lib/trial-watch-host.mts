import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { caught } from "./caught.js";
import { spawnRaw } from "./child-spawn.js";
import { now } from "./clock.js";
import { readTail, readText } from "./file-read.js";
import { ghJson } from "./gh.js";
import { asObject } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { diagDir, postComment, readFlagged } from "./pfn-scan-host.js";
import { requiredGroup } from "./regex-group.mts";
import type { LiveDump, Ports } from "./trial-watch.mts";
import { READ_ISSUE } from "./trial-watch.mts";
import { parseInstant } from "./window-arg.mts";
import { readKernelPowerResets } from "./windows-host.js";
import {
	isWindowsFresh,
	minuteLogPath,
	windowsReadingOf,
} from "./windows-memory.js";
import { requireKey } from "./workflow-core-config.js";
import { writeFd } from "./write-fd.js";

// guess, #7839
const MEMORY_TAIL_BYTES = 32 * 1024 * 1024;
// guess, #7839
const REMOVE_TIMEOUT_MS = 60_000;
const DUMP_STEM = /^watch-(\d\d)(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.dmp/;

const trialDir = () => process.env.WFC_TRIAL_DIR || "/mnt/c/diag/7744";
const windowsRoot = () => process.env.WFC_WINDOWS_ROOT || "/mnt/c";
const watchLog = () => path.join(trialDir(), "trial-watch.log");

function readOrEmpty(file: string): string {
	const r = readText(file);
	if (r.state === "unreadable") throw new Error(`${file}: ${r.message}`);
	return r.state === "read" ? r.data : "";
}

function readTrialStart(): number | null {
	const text = readOrEmpty(path.join(trialDir(), "trial-start.txt")).trim();
	if (text === "") return null;
	const ms = parseInstant(text);
	if (ms === null) throw new Error(`trial-start.txt reads '${text}'`);
	return ms;
}

function listDumpsIn(dir: string): string[] {
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir)
		.filter((n) => /\.dmp$/i.test(n))
		.map((n) => path.join(dir, n));
}

function listCrashDumps(): { path: string; at: number }[] {
	const win = path.join(windowsRoot(), "Windows");
	const memory = path.join(win, "MEMORY.DMP");
	const files = [
		...listDumpsIn(
			path.join(windowsRoot(), "Users", os.userInfo().username, "crashdumps"),
		),
		...listDumpsIn(path.join(win, "Minidump")),
		...(fs.existsSync(memory) ? [memory] : []),
	];
	return files.map((f) => ({ path: f, at: fs.statSync(f).mtimeMs }));
}

function stampOf(m: RegExpExecArray): number {
	const g = (n: number) => Number(requiredGroup(m, n, DUMP_STEM));
	return new Date(2000 + g(1), g(2) - 1, g(3), g(4), g(5), g(6)).getTime();
}

function listLiveDumps(): LiveDump[] {
	const dir = path.join(diagDir(), "dumps");
	if (!fs.existsSync(dir)) return [];
	const byStem = new Map<string, number>();
	for (const n of fs.readdirSync(dir)) {
		const m = DUMP_STEM.exec(n);
		if (m) byStem.set(m[0], stampOf(m));
	}
	return [...byStem].map(([name, at]) => ({
		name,
		at,
		flagged: readFlagged(path.join(dir, `${name}.pfnscan.json`)),
	}));
}

function readWindowsAvailMb(since: number): number[] {
	const file = minuteLogPath();
	const tail = readTail(file, MEMORY_TAIL_BYTES);
	if (tail.state === "absent") throw new Error(`${file} is absent`);
	if (tail.state === "unreadable") throw new Error(`${file}: ${tail.message}`);
	const rows = parseJsonl(tail.data.text).rows;
	const first = Date.parse(String(rows[0]?.ts));
	if (tail.data.partial && !(first <= since))
		throw new Error(
			`${file}'s last ${MEMORY_TAIL_BYTES} bytes do not reach back to the window's start`,
		);
	return rows.flatMap((row) => {
		const reading = windowsReadingOf(row);
		if (!reading || !isWindowsFresh(reading)) return [];
		return Date.parse(String(row.ts)) >= since ? [reading.mb] : [];
	});
}

function readIssueState(): string {
	const view = ghJson([
		"issue",
		"view",
		String(READ_ISSUE),
		"--repo",
		requireKey("tracker"),
		"--json",
		"state",
	]);
	const state = asObject(view)?.state;
	if (typeof state !== "string")
		throw new Error(`gh issue view ${READ_ISSUE} gave no state`);
	return state;
}

function removeSelf(): string | null {
	const r = spawnRaw(
		"bash",
		[path.join(import.meta.dirname, "..", "remove-trial-watch.sh")],
		{ timeout: REMOVE_TIMEOUT_MS, killSignal: "SIGKILL" },
	);
	if (r.error) return r.error.message;
	return r.status === 0 ? null : r.stderr.trim() || `exited ${r.status}`;
}

export const ports: Ports = {
	now,
	readTrialStart,
	readIssueState,
	listCrashDumps,
	readPowerEvents: readKernelPowerResets,
	listLiveDumps,
	readWindowsAvailMb,
	lastRecords: () => readOrEmpty(watchLog()).split("\n").filter(Boolean),
	record: (line) => fs.appendFileSync(watchLog(), `${line}\n`),
	post: (body) => {
		try {
			postComment(READ_ISSUE, body);
			return null;
		} catch (e) {
			return caught(e).message;
		}
	},
	removeSelf,
	say: (line) => writeFd(2, `${new Date(now()).toISOString()} ${line}\n`),
};
