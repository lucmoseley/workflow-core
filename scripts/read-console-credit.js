#!/usr/bin/env node

const path = require("node:path");
const { parseArgs } = require("node:util");
const {
	CHROME_TIMEOUT_MS_A_PAGE,
	spawnChild,
} = require("./lib/child-spawn.js");
const {
	appendConsoleRow,
	parseConsoleRead,
} = require("./lib/console-credit.js");
const { readSeatAccount } = require("./lib/seat-account.mts");
const {
	findOverflowSeat,
	readDeclaredSeats,
} = require("./lib/refill-seats.js");
const { orFallback } = require("./lib/caught.js");
const { clipToSentence } = require("./lib/clip-sentence.mts");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");

// workflow-core#4071 guess
const CHILD_TIMEOUT_MS = CHROME_TIMEOUT_MS_A_PAGE + 30_000;
const PROMPT_FILE = path.join(__dirname, "lib", "console-credit-prompt.txt");
// guess, workflow-core#7149: the panel line for a logged-out ~/.claude2 measured 330 chars
const FAILURE_CHARS = 400;

/**
 * @typedef {{status: number|null, stdout: string, stderr: string}} ChildRun
 * @typedef {{runChild: (planDir: string) => ChildRun}} Deps
 */

/** @param {string} planDir */
function runChromeChild(planDir) {
	return spawnChild(
		process.execPath,
		[
			path.join(__dirname, "claude-child.js"),
			"chrome",
			"--config-dir",
			planDir,
			"--pages",
			"1",
			"--prompt-file",
			PROMPT_FILE,
		],
		{ cwd: "/", timeout: CHILD_TIMEOUT_MS },
	);
}

/**
 * @param {ChildRun} child
 * @param {string} planDir
 */
function parseChildRun(child, planDir) {
	if (child.status !== 0) {
		const firstLine = child.stderr.trim().replace(/\n[\s\S]*/, "");
		return {
			why: `the Chrome child failed: ${clipToSentence(firstLine, FAILURE_CHARS) || `exit ${child.status}`}`,
		};
	}
	return parseConsoleRead(child.stdout, readSeatAccount(planDir));
}

/** @type {Deps} */
const DEFAULT_DEPS = { runChild: runChromeChild };

/**
 * @param {string[]} args
 * @param {Deps} [deps]
 * @returns {number}
 */
function main(args, deps = DEFAULT_DEPS) {
	/** @type {string[]} */
	const positionals = orFallback(
		() => parseArgs({ args, allowPositionals: true }).positionals,
		[],
	);
	const [keyVar, ...rest] = positionals;
	if (!keyVar || rest.length > 0) {
		writeFd(
			2,
			`usage: node ${scriptPath("read-console-credit.js")} <overflow key var>\n`,
		);
		return 2;
	}
	const list = readDeclaredSeats();
	const seat = list.errors.length > 0 ? null : findOverflowSeat(list, keyVar);
	if (!seat) {
		writeFd(
			2,
			`${keyVar} is no overflow seat in the seat file${list.errors.length > 0 ? `: ${list.errors.join("; ")}` : ""}\n`,
		);
		return 2;
	}
	const at = Date.now();
	const read = parseChildRun(deps.runChild(seat.dir), seat.dir);
	appendConsoleRow(seat, { at, ...read });
	if ("why" in read) {
		writeFd(2, `${seat.dir}: ${read.why}\n`);
		return 1;
	}
	writeFd(
		1,
		`${JSON.stringify({ seat: seat.dir, at, credits: read.credits })}\n`,
	);
	return 0;
}

module.exports = { main };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
