#!/usr/bin/env node
import { parseArgs } from "node:util";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { appendRun } from "./lib/commit-runs.mts";
import { readText } from "./lib/file-read.js";
import {
	buildHookRow,
	contextIn,
	parseSpool,
	startedAt,
} from "./lib/hook-row.mts";

const FLAG = { type: "string", default: "" } as const;

function readUptime(): number | null {
	const read = readText("/proc/uptime");
	const n =
		read.state === "read" ? Number(read.data.split(" ")[0]) : Number.NaN;
	return Number.isFinite(n) ? n : null;
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
	const { values: a } = parseArgs({
		args: argv,
		strict: true,
		options: {
			exit: FLAG,
			gates: FLAG,
			route: FLAG,
			"run-id": FLAG,
			into: FLAG,
			spool: FLAG,
			t0: FLAG,
			t1: FLAG,
			load: FLAG,
			cwd: FLAG,
		},
	});
	const read = a.spool ? readText(a.spool) : null;
	if (read?.state === "unreadable")
		process.stderr.write(
			`hook-run-row: could not read the hook's timings (${read.message}).\n`,
		);
	const spool = parseSpool(read?.state === "read" ? read.data : "");
	const args = { ...a, runId: a["run-id"] };
	const clock = { now: Date.now(), uptime: readUptime() };
	const context =
		contextIn(spool) ??
		(await import("./lib/commit-run-fields.mts")).readHookContext(
			a.cwd || process.cwd(),
			startedAt(args, clock),
		);
	const { dir, row } = buildHookRow(args, spool, context, clock);
	if (!a.into) return appendRun(dir, row);
	try {
		writeFileAtomic(a.into, JSON.stringify(row));
	} catch {
		process.stderr.write(
			`commit-runs: could not hand the pre-lock hook row to ${a.into}.\n`,
		);
	}
}

if (import.meta.main) await main();
