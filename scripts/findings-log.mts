#!/usr/bin/env node
// cli-args-exempt: workflow-core#8129

import { now } from "./lib/clock.js";
import { appendSignatureLine } from "./lib/fault-signature.js";
import { buildPromotionVet } from "./lib/file-issue-core.js";
import { buildHostPorts } from "./lib/file-issue-host.js";
import { readSubsystemMap } from "./lib/findings-log.mts";
import { runFindingsLog } from "./lib/findings-log-cli.mts";
import { hostFindingsStore } from "./lib/findings-log-store.mts";
import { gh } from "./lib/gh.js";
import { worktreeRoot } from "./lib/host-root.js";
import { fromEnv } from "./lib/session-id.js";
import { readTrackedFiles } from "./lib/title-area.mts";
import { requireKey } from "./lib/workflow-core-config.js";
import { writeFd } from "./lib/write-fd.js";

const repo = requireKey("tracker");
const { code, stdout, stderr } = runFindingsLog(process.argv.slice(2), {
	store: hostFindingsStore(repo),
	gh,
	repo,
	now: () => now(),
	vet: buildPromotionVet(buildHostPorts(), repo),
	tracked: () => readTrackedFiles(),
	subsystems: readSubsystemMap,
	session: fromEnv(),
	appendSignature: (line) => {
		appendSignatureLine(worktreeRoot(), line);
	},
});
if (stdout) writeFd(1, stdout);
if (stderr) writeFd(2, stderr);
process.exitCode = code;
