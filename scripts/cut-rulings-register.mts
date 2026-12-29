#!/usr/bin/env node
import { caught } from "./lib/caught.js";
import { parseOrExit } from "./lib/cli-args.js";
import { worktreeRoot } from "./lib/host-root.js";
import { runScriptStage } from "./lib/rulings-cut-run.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const SELF = scriptPath("cut-rulings-register.mts");
const USAGE = `usage:
  node ${SELF} script

  script  remove every delegated, superseded or reversed entry from this work tree's rulings register, merge exact duplicates of his own words, drop the removed schema fields, repair governed paths and rewrite tracked citations of removed ids`;

const say = (fd: 1 | 2, line: string) => writeFd(fd, `${line}\n`);

parseOrExit(process.argv.slice(2), {
	usage: USAGE,
	commands: { script: { usage: USAGE, flags: {} } }, // ruling:R8672-1 ruling:R8674-1
});

try {
	for (const line of runScriptStage(worktreeRoot())) say(1, line);
} catch (e) {
	say(2, `cut-rulings-register: ${caught(e).message}`);
	process.exitCode = 2;
}
