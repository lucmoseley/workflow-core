#!/usr/bin/env node
const arbiterLedger = require("./lib/arbiter-ledger.js");
const {
	flagValue,
	parseOrCode,
	printExit,
	usageRefusal,
} = require("./lib/cli-args.js");
const { scriptPath } = require("./lib/script-path.js");
const { repoRoot } = require("./lib/git.js");
const { writeFd } = require("./lib/write-fd.js");
const { sleepSync } = require("./lib/sleep-sync.mts");
const { readLanding } = require("./lib/landing-reading.mts");
const {
	WAIT_BOUND_MS,
	WAIT_POLL_MS,
	buildWaitLines,
	waitForLanding,
} = require("./lib/landing-wait.js");
const { fromEnv } = require("./lib/session-id.js");

const USAGE = `usage: node ${scriptPath("landing-status.js")} [--session <id>] [--wait [--for <step>]]
  the session defaults to CLAUDE_CODE_SESSION_ID
  --wait  re-read every ${WAIT_POLL_MS / 1000} s until nothing of the session's is queued, or
          ${WAIT_BOUND_MS / 60_000} min; run it with run_in_background to be told when it lands; a
          background job whose next step needs the commits on main runs it in
          the foreground under \`timeout 540\`, re-run, with --for, and
          otherwise ends on result: naming them queued
  --for   the next step that needs the commits on main; a background job's
          --wait is refused without it`;

/** @type {import("./lib/cli-args.js").CliSpec} */
const CLI = {
	usage: USAGE,
	flags: { "--session": "value", "--wait": "boolean", "--for": "value" },
};

/** @param {string} line */
const say = (line) => writeFd(1, `${line}\n`);

/** @param {string} line */
const fail = (line) => writeFd(2, `landing-status: ${line}\n`);

/** @param {Parameters<typeof flagValue>[0]} flags */
function stepMisuse(flags) {
	if (flags["--for"] === undefined) return null;
	if (!flagValue(flags, "--for")?.trim()) return "--for names no step";
	return flags["--wait"] === undefined ? "--for goes with --wait" : null;
}

/** @param {string[]} [argv] @returns {number} */
function main(argv = process.argv.slice(2)) {
	const parsed = parseOrCode(argv, CLI);
	if (typeof parsed === "number") return parsed;
	const misuse = stepMisuse(parsed.flags);
	if (misuse) return printExit(usageRefusal(USAGE, misuse));
	const root = repoRoot();
	if (root === null) {
		fail("not in a git checkout");
		return 1;
	}
	const sessionId = flagValue(parsed.flags, "--session") || fromEnv();
	if (!sessionId)
		return printExit(
			usageRefusal(
				USAGE,
				"no session id: pass --session <id> or run inside a session",
			),
		);
	/** @param {readonly string[]} waited */
	const read = (waited) =>
		readLanding(
			{
				root,
				cwd: process.cwd(),
				sessionId,
				ledgerRoot: arbiterLedger.ledgerRoot(),
				fail,
			},
			waited,
		);
	if (parsed.flags["--wait"] === undefined) {
		const r = read([]);
		if ("fault" in r) return r.fault;
		for (const line of r.lines) say(line);
		return 0;
	}
	// workflow-core#4617
	const t0 = Date.now();
	const o = waitForLanding(read, {
		sleep: sleepSync,
		elapsed: () => Date.now() - t0,
	});
	if (o.kind === "fault") return o.code;
	for (const line of o.reading.lines) say(line);
	for (const line of buildWaitLines(o)) say(line);
	return 0;
}

if (require.main === module) process.exit(main());

module.exports = { main };
