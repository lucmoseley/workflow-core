import fs from "node:fs";
import path from "node:path";
import { caught } from "./caught.js";
import { now } from "./clock.js";
import { readJson, readText } from "./file-read.js";
import { isObject } from "./json-shape.mts";
import { diagDir, postComment, scanAndReport } from "./pfn-scan-host.js";
import type { Dump, Ports } from "./pfn-watch.mts";
import { REPORT_ISSUE } from "./pfn-watch.mts";
import { sleepSync } from "./sleep-sync.mts";
import { readWindowsBoots, runTask } from "./windows-host.js";
import { writeFd } from "./write-fd.js";

const DUMP_NAME = /^watch-\d{6}-\d{6}\.dmp$/;
const SCAN_SUFFIX = ".pfnscan.json";
const dumpsDir = () => path.join(diagDir(), "dumps");
const dumpPath = (name: string) => path.join(dumpsDir(), name);
const watchLog = () => path.join(diagDir(), "pfn-watch.log");

function readOrEmpty(file: string): string {
	const r = readText(file);
	if (r.state === "unreadable") throw new Error(`${file}: ${r.message}`);
	return r.state === "read" ? r.data : "";
}

function flaggedIn(file: string): string[] | null {
	const r = readJson(file);
	if (r.state !== "read" || !isObject(r.data)) return null;
	const { flagged } = r.data;
	if (!Array.isArray(flagged)) return null;
	return flagged.map((f) => (isObject(f) ? String(f.pfn) : ""));
}

function listDumps(): Dump[] {
	const names = fs.readdirSync(dumpsDir()).sort();
	const seen = new Set<string>();
	for (const n of names)
		if (
			n.endsWith(SCAN_SUFFIX) &&
			!DUMP_NAME.test(n.slice(0, -SCAN_SUFFIX.length))
		)
			for (const pfn of flaggedIn(path.join(dumpsDir(), n)) ?? [])
				seen.add(pfn);
	return names
		.filter((n) => DUMP_NAME.test(n))
		.map((name): Dump => {
			const base = dumpPath(name);
			const flagged = flaggedIn(`${base}${SCAN_SUFFIX}`);
			if (flagged === null)
				return {
					name,
					state: fs.existsSync(`${base}.pfnscan.failed`)
						? "failed"
						: "unscanned",
				};
			const fresh = flagged.some((pfn) => !seen.has(pfn));
			for (const pfn of flagged) seen.add(pfn);
			if (flagged.length === 0) return { name, state: "clean" };
			return { name, state: fresh ? "dirty" : "repeat" };
		});
}

function saveEvidence(name: string): string {
	const boots = readWindowsBoots();
	if (boots.length === 0)
		return "Boot trace and counters not copied: wevtutil read no boot.";
	const boot = Math.max(...boots);
	if (fs.statSync(dumpPath(name)).mtimeMs < boot)
		return "Boot trace and counters not copied: the dump predates the latest Windows boot.";
	const dest = `${dumpPath(name)}.evidence`;
	const copied: string[] = [];
	for (const kind of ["etw", "perf"]) {
		const src = path.join(path.dirname(diagDir()), kind);
		if (!fs.existsSync(src)) continue;
		fs.mkdirSync(path.join(dest, kind), { recursive: true });
		for (const file of fs.readdirSync(src)) {
			if (fs.statSync(path.join(src, file)).mtimeMs < boot) continue;
			fs.copyFileSync(path.join(src, file), path.join(dest, kind, file));
			copied.push(`${kind}\\${file}`);
		}
	}
	return `Copied beside the dump, as \`${name}.evidence\\\`: ${copied.join(", ") || "nothing written since the boot"}.`;
}

export const ports: Ports = {
	now,
	sleep: sleepSync,
	readLog: () => readOrEmpty(path.join(diagDir(), "dumps.log")),
	startTask: runTask,
	listDumps,
	scan: (name) => {
		const started = now();
		fs.rmSync(`${dumpPath(name)}.pfnscan.failed`, { force: true });
		const r = scanAndReport(dumpPath(name), undefined);
		return { ...r, seconds: Math.round((now() - started) / 1000) };
	},
	markFailed: (name, why) =>
		fs.writeFileSync(`${dumpPath(name)}.pfnscan.failed`, `${why}\n`),
	saveEvidence,
	remove: (name) => {
		fs.rmSync(dumpPath(name), { force: true });
		fs.rmSync(`${dumpPath(name)}.pfnscan.failed`, { force: true });
	},
	lastRecord: () => readOrEmpty(watchLog()).trim().split("\n").at(-1) ?? null,
	record: (line) => fs.appendFileSync(watchLog(), `${line}\n`),
	post: (body) => {
		try {
			postComment(REPORT_ISSUE, body);
			return null;
		} catch (e) {
			return caught(e).message;
		}
	},
	say: (line) => writeFd(2, `${new Date(now()).toISOString()} ${line}\n`),
};
