#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { caught } from "./lib/caught.js";
import { now as clockNow } from "./lib/check.js";
import {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} from "./lib/cli-args.js";
import { dataOrThrow, readJson } from "./lib/file-read.js";
import { worktreeRoot } from "./lib/host-root.js";
import { readJsonl } from "./lib/jsonl.js";
import { CUTS, DATASET, parseCuts } from "./lib/lapse-check.mts";
import {
	judgeRun,
	newestLimits,
	parseLapseRows,
	parseMeasured,
	parseRecord,
	parseUnits,
	RECORD,
	UNITS,
} from "./lib/machinery-rescore.mts";
import { scriptPath } from "./lib/script-path.js";
import { parseInstant } from "./lib/window-arg.mts";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("rescore-machinery.mts")} [--measured <file>] [--unit <id>] [--now <iso>] [--write --issue <n>] [--root <dir>]
  --measured  {"<unit>": {"seconds": s, "catches": n, "tickets": n} | {"verdict": "keep|rebuild|demote|cut|remove", "why": "…", "predictedPer100": n}}: this quarter's figures; a unit left out keeps its ruled verdict, and --write refuses while one is
  --unit      re-score this one unit, on a lapse-check flag: the baseline and budget are not re-set
  --now       the reading instant (default: WFC_NOW, else the clock)
  --write     append the run's row to ${RECORD}; needs --issue, the due or flag ticket the run works
  --root      the repo whose ${UNITS}, ${RECORD}, ${CUTS} and ${DATASET} are read, and the row written (default: the checkout it runs in)
Exit: 0 judged; 2 refused; 3 an input unread or malformed, nothing judged`;

function readInputs(root: string, measuredFile: string | undefined) {
	const units = parseUnits(dataOrThrow(readJson(path.join(root, UNITS))));
	const record = parseRecord(readJsonl(path.join(root, RECORD))?.rows);
	const limits = newestLimits(record);
	const lapse = parseLapseRows(
		readJsonl(path.join(root, DATASET))?.rows ?? [],
		DATASET,
	);
	const spent = parseCuts(dataOrThrow(readJson(path.join(root, CUTS))))
		.filter((c) => c.restoredAt === null)
		.reduce((a, c) => a + c.predictedPer100, 0);
	const measured =
		measuredFile === undefined
			? new Map()
			: parseMeasured(dataOrThrow(readJson(measuredFile)), measuredFile, units);
	return { units, limits, lapse, spent, measured };
}

function main(): number {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--measured": "value",
			"--unit": "value",
			"--now": "value",
			"--write": "boolean",
			"--issue": "value",
			"--root": "value",
		},
	});
	const root = path.resolve(flagValue(flags, "--root") ?? worktreeRoot());
	const write = "--write" in flags;
	const issue = Number(flagValue(flags, "--issue"));
	if (write && !(Number.isInteger(issue) && issue > 0))
		return exitWith(usageRefusal(USAGE, "--write needs --issue <n>"));
	const now = flagValue(flags, "--now");
	const nowMs = now === undefined ? clockNow() : parseInstant(now);
	if (nowMs === null)
		return exitWith(usageRefusal(USAGE, "--now is not a date"));
	const only = flagValue(flags, "--unit");
	let run: ReturnType<typeof judgeRun>;
	try {
		run = judgeRun(readInputs(root, flagValue(flags, "--measured")), {
			only,
			nowMs,
		});
	} catch (e) {
		writeFd(2, `rescore-machinery: ${caught(e).message}\n`);
		return 3;
	}
	if (run === null)
		return exitWith(
			usageRefusal(USAGE, `--unit ${only} is no registered unit`),
		);
	writeFd(1, `${run.text}\n`);
	if (!write) return 0;
	if (run.unmeasured.length > 0) {
		writeFd(
			2,
			`rescore-machinery: nothing written: ${run.unmeasured.join(", ")} not re-measured; give each figures or a judged verdict in --measured\n`,
		);
		return 2;
	}
	fs.appendFileSync(
		path.join(root, RECORD),
		`${JSON.stringify({ ...run.row, issue })}\n`,
	);
	return 0;
}

if (import.meta.main) process.exitCode = main();
