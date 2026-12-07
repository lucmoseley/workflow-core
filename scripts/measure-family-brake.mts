#!/usr/bin/env node

import { flagValue, parseOrExit } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { MEASURE_USAGE, measureFamilyBrake } from "./lib/family-brake.mts";
import { gh } from "./lib/gh.js";
import { requireKey } from "./lib/workflow-core-config.js";
import { writeFd } from "./lib/write-fd.js";

if (import.meta.main) {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: MEASURE_USAGE,
		flags: { "--days": "value", "--json": "boolean" },
	});
	const out = measureFamilyBrake(
		{
			days: flagValue(flags, "--days") ?? null,
			json: flags["--json"] === true,
		},
		{ gh, repo: requireKey("tracker"), now: now() },
	);
	writeFd(1, out.stdout);
	writeFd(2, out.stderr);
	process.exitCode = out.code;
}
