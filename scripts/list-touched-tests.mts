#!/usr/bin/env node
import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { worktreeRoot } from "./lib/host-root.js";
import { selectOwnTouched } from "./lib/own-touched.mts";
import { writeFd } from "./lib/write-fd.js";

const UNBOUNDED = "--unbounded";
const USAGE = `usage: list-touched-tests.mts <pytest|vitest> [${UNBOUNDED}]`;

export function main(argv = process.argv.slice(2)): number {
	const args = parseOrCode(argv, {
		usage: USAGE,
		flags: { [UNBOUNDED]: "boolean" },
		min: 1,
		max: 1,
	});
	if (typeof args === "number") return args;
	const [suite] = args.positionals;
	if (suite !== "pytest" && suite !== "vitest") {
		writeFd(2, `list-touched-tests: no suite named ${suite}\n${USAGE}\n`);
		return 2;
	}
	const { files, banner, note, fellBack } = selectOwnTouched(worktreeRoot(), {
		suite,
		unbounded: args.flags[UNBOUNDED] === true,
	});
	writeFd(2, note + banner);
	if (fellBack) {
		writeFd(
			2,
			"list-touched-tests: a selection that fell back may miss a touched test, so none is listed\n",
		);
		return 1;
	}
	writeFd(1, files.map((f) => `${f}\n`).join(""));
	return 0;
}

if (import.meta.main)
	try {
		process.exitCode = main();
	} catch (e) {
		writeFd(
			2,
			`list-touched-tests: the touched tests could not be selected: ${caught(e).message.trim()}\n`,
		);
		process.exitCode = 1;
	}
