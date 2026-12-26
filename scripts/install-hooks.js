#!/usr/bin/env node
const { gitCommonDirOrThrow } = require("./lib/git.js");
const { HUSKY_LOOKUP, pinHooks, shimPaths } = require("./lib/husky-shim.js");
const { writeFd } = require("./lib/write-fd.js");

const commonDir = gitCommonDirOrThrow(process.cwd());
const { shim } = shimPaths(commonDir);
const found = pinHooks(commonDir);
if (found === "unknown") {
	writeFd(
		2,
		`install-hooks: BROKEN — ${shim} no longer carries husky's hook lookup \`${HUSKY_LOOKUP}\`, so a worktree's hooks cannot be pointed at its own tree. Read the installed husky's shim and update HUSKY_LOOKUP in scripts/lib/husky-shim.js (workflow-core#3138).\n`,
	);
	process.exit(2);
}
if (found === "absent")
	writeFd(
		2,
		`install-hooks: no ${shim}, so no hook was pointed at its own tree.\n`,
	);
