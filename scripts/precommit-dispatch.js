#!/usr/bin/env node
const fs = require("node:fs");
const { caught, ignoreFailure, orFallback } = require("./lib/caught.js");
const { flagValue, parseOrCode } = require("./lib/cli-args.js");
const {
	gatesKey,
	gatesStampFile,
	readGatesStamp,
	writeGatesStamp,
} = require("./lib/commit-key.js");
const { dispatch, gateSetOf } = require("./lib/precommit-dispatch.js");
const {
	computed,
	existsUnder,
	factsAt,
	load,
	readStaged,
} = require("./lib/precommit-dispatch-ports.js");
const { GATES } = require("./lib/precommit-gates.js");
const { catchSignals } = require("./lib/hook-entry.js");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");

/** @returns {Promise<number>} */
async function main() {
	const interrupted = catchSignals();
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: `node ${scriptPath("precommit-dispatch.js")} [--gates=merge|--gates=batch|--gates=tested]`,
		flags: { "--gates": "value" },
	});
	if (typeof parsed === "number") return parsed;
	const cwd = process.cwd();
	const record = process.env.WFC_GATE_RECORD;
	delete process.env.WFC_GATE_RECORD;
	const stamp = gateStamp(record);
	return dispatch({
		rows: GATES,
		gates: gateSetOf(flagValue(parsed.flags, "--gates")),
		ports: {
			staged: () => readStaged(cwd),
			computed,
			exists: existsUnder(cwd),
			fact: factsAt(cwd, writeFd),
			load,
			write: writeFd,
			interrupted,
			timing: process.env.WFC_ROW_TIMING === "1",
			...stamp,
		},
	});
}

/**
 * @param {string | undefined} record
 * @returns {{ stamped: () => Set<string> | null,
 *   record?: (ids: string[]) => void }}
 */
function gateStamp(record) {
	const keyNow = () => orFallback(() => gatesKey(), null);
	/** @type {string | null | undefined} */
	let key;
	const keyAtStart = () => {
		if (key === undefined) key = keyNow();
		return key;
	};
	if (record) keyAtStart();
	const stamped = () => {
		const file = orFallback(() => gatesStampFile(), null);
		if (file === null || !fs.existsSync(file)) return null;
		const at = keyAtStart();
		return at === null ? null : readGatesStamp(file, at);
	};
	if (!record) return { stamped };
	return {
		stamped,
		record: (ids) => {
			const at = keyAtStart();
			if (at === null || keyNow() !== at) return;
			ignoreFailure(() => writeGatesStamp(record, at, ids));
		},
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
