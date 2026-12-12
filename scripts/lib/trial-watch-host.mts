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
import type { Ports, PowerEvent, ScannedDump } from "./trial-watch.mts";
import { READ_ISSUE } from "./trial-watch.mts";
import { wevtutilBin } from "./windows-host.js";
import {
	isWindowsFresh,
	minuteLogPath,
	windowsReadingOf,
} from "./windows-memory.js";
import { requireKey } from "./workflow-core-config.js";
import { writeFd } from "./write-fd.js";

// guess: a minute line runs ~1 KB, so 7 days is ~10 MB; 3x headroom, #7839
const MEMORY_TAIL_BYTES = 32 * 1024 * 1024;
// guess: wevtutil answers in 0.12 s, 3.9 s on a degraded bridge (#4081); #7839
const WEVTUTIL_TIMEOUT_MS = 30_000;
// guess: systemctl and rm, #7839
const REMOVE_TIMEOUT_MS = 60_000;
const SCAN_NAME =
	/^watch-(\d\d)(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.dmp\.pfnscan\.json$/;

const trialDir = () => process.env.WFC_TRIAL_DIR || "/mnt/c/diag/7744";
const windowsRoot = () => process.env.WFC_WINDOWS_ROOT || "/mnt/c";
const watchLog = () => path.join(trialDir(), "trial-watch.log");

function readOrEmpty(file: string): string {
	const r = readText(file);
	if (r.state === "unreadable") throw new Error(`${file}: ${r.message}`);
	return r.state === "read" ? r.data : "";
}

function trialStart(): number | null {
	const text = readOrEmpty(path.join(trialDir(), "trial-start.txt")).trim();
	if (text === "") return null;
	const ms = Date.parse(text);
	if (Number.isNaN(ms)) throw new Error(`trial-start.txt reads '${text}'`);
	return ms;
}

function dumpsIn(dir: string): string[] {
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir)
		.filter((n) => /\.dmp$/i.test(n))
		.map((n) => path.join(dir, n));
}

function crashDumps(): { path: string; at: number }[] {
	const win = path.join(windowsRoot(), "Windows");
	const files = [
		...dumpsIn(
			path.join(windowsRoot(), "Users", os.userInfo().username, "crashdumps"),
		),
		...dumpsIn(path.join(win, "Minidump")),
		...(fs.existsSync(path.join(win, "MEMORY.DMP"))
			? [path.join(win, "MEMORY.DMP")]
			: []),
	];
	return files.map((f) => ({ path: f, at: fs.statSync(f).mtimeMs }));
}

function powerEvents(since: number): PowerEvent[] {
	const query = `*[System[Provider[@Name='Microsoft-Windows-Kernel-Power'] and (EventID=41 or EventID=142) and TimeCreated[@SystemTime>='${new Date(since).toISOString()}']]]`;
	const r = spawnRaw(wevtutilBin(), ["qe", "System", `/q:${query}`, "/f:xml"], {
		timeout: WEVTUTIL_TIMEOUT_MS,
		killSignal: "SIGKILL",
	});
	if (r.error) throw new Error(`wevtutil: ${r.error.message}`);
	if (r.status !== 0)
		throw new Error(`wevtutil exited ${r.status}: ${r.stderr.trim()}`);
	return r.stdout.split("</Event>").flatMap((ev): PowerEvent[] => {
		const id = Number(/<EventID>(\d+)<\/EventID>/.exec(ev)?.[1]);
		const at = Date.parse(/SystemTime='([^']+)'/.exec(ev)?.[1] ?? "");
		if ((id !== 41 && id !== 142) || Number.isNaN(at)) return [];
		const field = id === 41 ? "BugcheckCode" : "ResetReasonMask";
		const value = new RegExp(`Name='${field}'>([^<]*)<`).exec(ev)?.[1];
		return [{ id, at, detail: `${field} ${value ?? "unread"}` }];
	});
}

function scannedDumps(): ScannedDump[] {
	const dir = path.join(diagDir(), "dumps");
	if (!fs.existsSync(dir)) return [];
	return fs.readdirSync(dir).flatMap((n): ScannedDump[] => {
		const m = SCAN_NAME.exec(n);
		const flagged = m ? readFlagged(path.join(dir, n)) : null;
		if (!m || flagged === null) return [];
		const [yy, mo, dd, hh, mi, ss] = m.slice(1).map(Number);
		const at = new Date(
			2000 + (yy ?? 0),
			(mo ?? 1) - 1,
			dd,
			hh,
			mi,
			ss,
		).getTime();
		return [{ name: n.slice(0, -".pfnscan.json".length), at, flagged }];
	});
}

function memoryReadings(since: number): number[] {
	const file = minuteLogPath();
	const tail = readTail(file, MEMORY_TAIL_BYTES);
	if (tail.state === "absent") throw new Error(`${file} is absent`);
	if (tail.state === "unreadable") throw new Error(`${file}: ${tail.message}`);
	const rows = parseJsonl(tail.data.text).rows;
	const first = Date.parse(String(rows[0]?.ts));
	if (tail.data.partial && first > since)
		throw new Error(
			`${file}'s last ${MEMORY_TAIL_BYTES} bytes start after the 7-day window`,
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
	trialStart,
	readIssueState,
	crashDumps,
	powerEvents,
	scannedDumps,
	memoryReadings,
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
