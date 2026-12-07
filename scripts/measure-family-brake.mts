#!/usr/bin/env node

import { flagValue, parseOrExit } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { DEFAULT_DAYS, measureFamilyBrake } from "./lib/family-brake.mts";
import { gh } from "./lib/gh.js";
import { requireKey } from "./lib/workflow-core-config.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node scripts/measure-family-brake.mts [--days N] [--json]\n  Replays the last N days (default ${DEFAULT_DAYS}) of filings through the family brake.`;

if (import.meta.main) {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--days": "value", "--json": "boolean" },
	});
	const given = flagValue(flags, "--days");
	const days = given === undefined ? DEFAULT_DAYS : Number(given);
	if (!Number.isInteger(days) || days < 1) {
		writeFd(
			2,
			"measure-family-brake: --days takes a whole number of days, 1 or more.\n",
		);
		process.exitCode = 2;
	} else
		writeFd(
			1,
			measureFamilyBrake(
				{ days, json: flags["--json"] === true },
				{ gh, repo: requireKey("tracker"), now: now() },
			),
		);
}
