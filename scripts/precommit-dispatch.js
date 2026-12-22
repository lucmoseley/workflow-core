#!/usr/bin/env node
const fs = require("node:fs");
const { caught } = require("./lib/caught.js");
const {
	flagValue,
	parseOrCode,
	printExit,
	usageRefusal,
} = require("./lib/cli-args.js");
const {
	dispatch,
	GATE_SET_NAMES,
	gateSetOf,
} = require("./lib/precommit-dispatch.js");
const {
	computed,
	existsUnder,
	factsAt,
	load,
	readStaged,
} = require("./lib/precommit-dispatch-ports.js");
const { openRowPool } = require("./lib/precommit-row-pool.mts");
const { readHookContext } = require("./lib/commit-run-fields.mts");
const { GATES } = require("./lib/precommit-gates.js");
const { catchSignals } = require("./lib/hook-entry.js");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE = `usage: node ${scriptPath("precommit-dispatch.js")} [--gates=${GATE_SET_NAMES.join("|")}]`;

/** @returns {Promise<number>} */
async function main() {
	/** @type {ReturnType<typeof openRowPool> | undefined} */
	let pool;
	const interrupted = catchSignals(() => sayInHand(pool?.inHand() ?? []));
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--gates": "value" },
	});
	if (typeof parsed === "number") return parsed;
	const gates = gateSetOf(flagValue(parsed.flags, "--gates"));
	if (gates === null)
		return printExit(usageRefusal(USAGE, "--gates names no gate set"));
	const cwd = process.cwd();
	const spoolFile = process.env.WFC_HOOK_SPOOL;
	delete process.env.WFC_HOOK_SPOOL;
	const spool = spoolOf(spoolFile);
	if (spoolFile)
		try {
			spool(`c\t${JSON.stringify(readHookContext(cwd))}`);
		} catch (e) {
			writeFd(
				2,
				`precommit-dispatch: could not read the hook row's context (${caught(e).message}).\n`,
			);
		}
	if (gates === "range") pool = openRowPool(); // ruling:R8309-2 ruling:R8309-5
	/** @type {string | undefined} */
	let running;
	process.once("beforeExit", () => {
		writeFd(
			2,
			`pre-commit: the ${running} gate never finished, so nothing judged what it reads.\n`,
		);
		process.exit(2);
	});
	return dispatch({
		rows: GATES,
		gates,
		ports: {
			staged: () => {
				const staged = readStaged(cwd);
				spool(`f\t${staged.length}`);
				return staged;
			},
			computed,
			exists: existsUnder(cwd),
			fact: factsAt(cwd, writeFd),
			load: (row) => {
				running = row.id;
				return load(row);
			},
			...(pool && { apart: pool }),
			write: writeFd,
			interrupted,
			timing: process.env.WFC_ROW_TIMING === "1",
			ran: (row, ms, exit) =>
				spool(`r\t${row.id}\t${Math.round(ms)}\t${exit}\t${row.policy}`),
		},
	});
}

/** @param {string[]} ids */
function sayInHand(ids) {
	if (ids.length > 0)
		writeFd(
			2,
			`pre-commit: a signal arrived while these gates ran: ${ids.join(", ")}.\n`,
		);
}

/**
 * @param {string | undefined} file
 * @returns {(line: string) => void}
 */
function spoolOf(file) {
	let failed = false;
	return (line) => {
		if (!file || failed) return;
		try {
			fs.appendFileSync(file, `${line}\n`);
		} catch (e) {
			failed = true;
			writeFd(
				2,
				`precommit-dispatch: could not write the hook row's timings (${caught(e).code}).\n`,
			);
		}
	};
}

module.exports = { main };

if (require.main === module)
	main().then(
		(code) => process.exit(code),
		(e) => {
			writeFd(2, `pre-commit: the dispatcher threw: ${caught(e).message}\n`);
			process.exit(2);
		},
	);
