#!/usr/bin/env node

import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { scriptPath } from "./lib/script-path.js";
import { runTrialWatch } from "./lib/trial-watch.mts";
import { ports } from "./lib/trial-watch-host.mts";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("trial-watch.mts")}`;

function main(argv = process.argv.slice(2)): number {
	const parsed = parseOrCode(argv, { usage: USAGE, min: 0, max: 0 });
	if (typeof parsed === "number") return parsed;
	try {
		return runTrialWatch(ports);
	} catch (e) {
		writeFd(2, `trial-watch: ${caught(e).message}\n`);
		return 1;
	}
}

if (import.meta.main) process.exitCode = main();
