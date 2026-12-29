#!/usr/bin/env node

const path = require("node:path");
const { parseArgs } = require("node:util");
const {
	CHROME_TIMEOUT_MS_A_PAGE,
	spawnChild,
} = require("./lib/child-spawn.js");
const { PAIR_WAIT_MS } = require("./lib/chrome-profile.mts");
const { COMMAND_START_MS, OPEN_WAIT_MS } = require("./lib/chrome-windows.mts");
const {
	appendConsoleRow,
	CONSOLE_SCHEMA,
	NOT_CONNECTED,
	parseConsoleRead,
	readChildWords,
} = require("./lib/console-credit.js");
const { readSeatAccount } = require("./lib/seat-account.mts");
const {
	findOverflowSeat,
	readDeclaredSeats,
} = require("./lib/refill-seats.js");
const { orFallback } = require("./lib/caught.js");
const { LOGIN_CHECK_TIMEOUT_MS } = require("./lib/launch-auth.js");
const { clipToSentence } = require("./lib/clip-sentence.mts");
const { scriptPath } = require("./lib/script-path.js");
const { sleepSync } = require("./lib/sleep-sync.mts");
const { writeFd } = require("./lib/write-fd.js");

// measured: a child's list, wake, close and group runs on a shut Chrome, workflow-core#8580
const CHILD_SCRIPT_RUNS = 9;
const CHILD_TIMEOUT_MS =
	LOGIN_CHECK_TIMEOUT_MS +
	CHROME_TIMEOUT_MS_A_PAGE +
	CHILD_SCRIPT_RUNS * COMMAND_START_MS +
	OPEN_WAIT_MS +
	PAIR_WAIT_MS;
// guess: past the 10 minutes that ended 99% of Windows shortages and the 15.5 that ended 90% of Chrome children, workflow-core#8541
const TURN_WAIT_MS = 60 * 60 * 1000; // ruling:R8541-3
// measured: the extension connected 8 s after the child gave up on it, workflow-core#8302; guess: over three times that
const RECONNECT_WAIT_MS = 30_000;
const PROMPT_FILE = path.join(__dirname, "lib", "console-credit-prompt.txt");
// guess, workflow-core#7149: the panel line for a logged-out ~/.claude2 measured 330 chars
const FAILURE_CHARS = 400;

/**
 * @typedef {{status: number|null, stdout: string, stderr: string}} ChildRun
 * @typedef {{runChild: (planDir: string, timeoutMs: number) => ChildRun, sleep: (ms: number) => void}} Deps
 */

/** @param {string} planDir @param {number} timeoutMs */
function runChromeChild(planDir, timeoutMs) {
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
			"--schema",
			JSON.stringify(CONSOLE_SCHEMA),
		],
		{
			cwd: "/",
			env: { ...process.env, WFC_CHROME_TURN_WAIT_MS: String(TURN_WAIT_MS) },
			timeout: timeoutMs,
		},
	);
}

/**
 * @param {ChildRun} child
 * @param {string} planDir
 */
function parseChildRun(child, planDir) {
	if (child.status !== 0) {
		const said = child.stderr.trim() || readChildWords(child.stdout).trim();
		const lines = said.split("\n");
		const cause =
			lines.findLast((line) => line.startsWith("claude-child: ")) ?? lines[0];
		return {
			why: `the Chrome child failed: ${clipToSentence(cause ?? "", FAILURE_CHARS) || `exit ${child.status}`}`,
		};
	}
	return parseConsoleRead(child.stdout, readSeatAccount(planDir));
}

/** @type {Deps} */
const DEFAULT_DEPS = { runChild: runChromeChild, sleep: sleepSync };

/**
 * @param {string} planDir
 * @param {Deps} deps
 */
function readConsole(planDir, { runChild, sleep }) {
	const run = () =>
		parseChildRun(runChild(planDir, TURN_WAIT_MS + CHILD_TIMEOUT_MS), planDir);
	const read = run();
	if (!("why" in read) || read.why !== NOT_CONNECTED) return read;
	sleep(RECONNECT_WAIT_MS);
	return run();
}

/**
 * @param {string[]} args
 * @param {Partial<Deps>} [over]
 * @returns {number}
 */
function main(args, over = {}) {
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
	const read = readConsole(seat.dir, { ...DEFAULT_DEPS, ...over });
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
