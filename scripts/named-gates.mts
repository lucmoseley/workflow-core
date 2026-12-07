#!/usr/bin/env node
import { flagValue, parseOrExit } from "./lib/cli-args.js";
import { parseErrLine } from "./lib/gh.js";
import { worktreeRoot } from "./lib/host-root.js";
import { readClosesNaming } from "./lib/named-gates.mts";
import { readHostTracker } from "./lib/refill-repos.js";
import { writeFd } from "./lib/write-fd.js";

const CLI = {
	usage: "usage: node named-gates.mts --since <ISO time>",
	flags: { "--since": "value" as const },
	max: 0,
};

function main(argv: string[]) {
	const { flags } = parseOrExit(argv, CLI);
	const since = Date.parse(flagValue(flags, "--since") ?? "");
	if (!Number.isFinite(since)) {
		writeFd(2, `named-gates: --since takes an ISO time.\n\n${CLI.usage}\n`);
		return 2;
	}
	const repo = readHostTracker(worktreeRoot());
	if (!repo) {
		writeFd(1, `${JSON.stringify({ closes: [], unread: [] })}\n`);
		return 0;
	}
	let read: ReturnType<typeof readClosesNaming>;
	try {
		read = readClosesNaming(repo, since);
	} catch (e) {
		writeFd(2, `named-gates: ${parseErrLine(e)}\n`);
		return 1;
	}
	writeFd(1, `${JSON.stringify(read)}\n`);
	return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
