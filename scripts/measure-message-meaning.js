#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./lib/caught.js");
const { parseOrCode } = require("./lib/cli-args.js");
const { quantile } = require("./lib/gate-judge-score.js");
const { askMeaning } = require("./lib/message-meaning.js");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE = `usage: node ${scriptPath("measure-message-meaning.js")} [--runs <n>]`;
const CASES = path.join(__dirname, "fixtures", "message-meaning-cases.json");

/**
 * @typedef {import("./lib/message-meaning.js").Meaning} Meaning
 * @typedef {{secret?: boolean, stepsElsewhere?: boolean, approval?: string[],
 *   whoActs?: string[]}} Want
 * @typedef {{id: string, text: string, want: Want}} Case
 */

/** @param {string} text */
const out = (text) => writeFd(1, `${text}\n`);

/** @param {string} text */
function measureOne(text) {
	const startedAt = Date.now();
	const read = askMeaning(text);
	return { ms: Date.now() - startedAt, read };
}

/**
 * @param {Want} want
 * @param {Meaning} meaning
 * @returns {string[]}
 */
function wrongFields(want, meaning) {
	const got = {
		secret: Boolean(meaning.secret),
		stepsElsewhere: Boolean(meaning.stepsElsewhere),
		approval: [...meaning.approval.keys()],
		whoActs: [...meaning.whoActs.keys()],
	};
	return Object.entries(want)
		.filter(
			([field, value]) =>
				JSON.stringify(value) !==
				JSON.stringify(got[/** @type {keyof Meaning} */ (field)]),
		)
		.map(([field]) => field);
}

/** @param {number} runs */
function measure(runs) {
	/** @type {{cases: Case[]}} */
	const { cases } = JSON.parse(fs.readFileSync(CASES, "utf8"));
	/** @type {number[]} */
	const times = [];
	let wrong = 0;
	for (const { id, text, want } of cases)
		for (let run = 1; run <= runs; run++) {
			const { ms, read } = measureOne(text);
			times.push(ms);
			const faults =
				"why" in read
					? [`unread: ${read.why}`]
					: wrongFields(want, read.reading);
			if (faults.length === 0) continue;
			wrong++;
			out(`${id} run ${run}: ${faults.join(", ")}`);
		}
	times.sort((a, b) => a - b);
	const seconds = (/** @type {number} */ q) =>
		(quantile(times, q) / 1000).toFixed(1);
	out(
		`${wrong} of ${times.length} readings wrong; median ${seconds(0.5)} s, p90 ${seconds(0.9)} s, max ${seconds(1)} s`,
	);
	return wrong > 0 ? 1 : 0;
}

function main() {
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--runs": "value" },
	});
	if (typeof parsed === "number") return parsed;
	const runs = Number(parsed.flags["--runs"] ?? 1);
	if (!Number.isInteger(runs) || runs < 1) {
		writeFd(2, `--runs is a whole number, 1 or more.\n${USAGE}\n`);
		return 2;
	}
	try {
		return measure(runs);
	} catch (e) {
		writeFd(2, `${caught(e).message}\n`);
		return 1;
	}
}

process.exitCode = main();
