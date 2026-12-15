#!/usr/bin/env node
// cli-args-exempt: #8129

import { now } from "./lib/clock.js";
import { readTrackedFiles } from "./lib/findings-log.mts";
import { runFindingsLog } from "./lib/findings-log-cli.mts";
import { hostFindingsStore } from "./lib/findings-log-store.mts";
import { gh } from "./lib/gh.js";
import { fromEnv } from "./lib/session-id.js";
import { requireKey } from "./lib/workflow-core-config.js";
import { writeFd } from "./lib/write-fd.js";

const repo = requireKey("tracker");
const { code, stdout, stderr } = runFindingsLog(process.argv.slice(2), {
	store: hostFindingsStore(repo),
	gh,
	repo,
	now: () => now(),
	tracked: () => readTrackedFiles(),
	session: fromEnv(),
});
if (stdout) writeFd(1, stdout);
if (stderr) writeFd(2, stderr);
process.exitCode = code;
