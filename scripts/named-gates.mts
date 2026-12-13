#!/usr/bin/env node
import { flagValue, parseOrExit } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { parseErrLine } from "./lib/gh.js";
import { worktreeRoot } from "./lib/host-root.js";
import { readClosesNaming } from "./lib/named-gates.mts";
import { readHostTracker } from "./lib/refill-repos.js";
import { parseWindow } from "./lib/window-arg.mts";
import { writeFd } from "./lib/write-fd.js";

const CLI = {
	usage: "usage: node named-gates.mts --since <time|date|Nd>",
	flags: { "--since": "value" as const },
	max: 0,
};

function main(argv: string[]) {
	const { flags } = parseOrExit(argv, CLI);
	const raw = flagValue(flags, "--since");
	const w =
		raw === undefined
			? "--since is required"
			: parseWindow({ since: raw, now: now() });
	if (typeof w === "string") {
		writeFd(2, `named-gates: ${w}\n\n${CLI.usage}\n`);
		return 2;
	}
	const since = w.since;
	const window = {
		since: new Date(since).toISOString(),
		until: new Date(w.until).toISOString(),
	};
	const repo = readHostTracker(worktreeRoot());
	if (!repo) {
		writeFd(1, `${JSON.stringify({ ...window, closes: [], unread: [] })}\n`);
		return 0;
	}
	let read: ReturnType<typeof readClosesNaming>;
	try {
		read = readClosesNaming(repo, since);
	} catch (e) {
		writeFd(2, `named-gates: ${parseErrLine(e)}\n`);
		return 1;
	}
	writeFd(1, `${JSON.stringify({ ...window, ...read })}\n`);
	return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
