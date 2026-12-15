#!/usr/bin/env node
// #8064

const fs = require("node:fs");
const path = require("node:path");
const { scriptPath } = require("./lib/script-path.js");
const { flagValue, parseOrExit } = require("./lib/cli-args");
const { writeFd } = require("./lib/write-fd.js");
const { caught } = require("./lib/caught.js");
const { now: clockNow } = require("./lib/check");
const { gh, ghJson } = require("./lib/gh");
const { hostRoot } = require("./lib/host-root");
const { requireKey } = require("./lib/workflow-core-config");
const lapse = require("./lib/lapse-check.js");

const USAGE = `usage: node ${scriptPath("measure-lapse-check.js")} [--now <iso>] [--classified <file> [--write]] [--json] [--root <dir>]
  --now         the reading instant (default: WFC_NOW, else the clock); the window is the ${lapse.WINDOW_DAYS} whole UTC days before it
  --classified  {"<n>": {"escape": true|false, "founderReaching": bool, "outsideVisible": bool}} for each candidate the last weekly row did not classify (it may re-classify one): print the rate and readings
  --write       with --classified, append the weekly row to ${lapse.DATASET}
  --json        the candidates, or the row, as JSON
  --root        the repo whose tracker, ${lapse.CUTS} and dataset are read (default: this host)`;

const FIELDS = "number,title,body,closedAt";

/**
 * @param {string} tracker
 * @param {string} search
 * @param {string} fields
 * @returns {import("./lib/lapse-check.js").ClosedIssue[]}
 */
function listClosed(tracker, search, fields) {
	const rows = ghJson(
		[
			"issue",
			"list",
			"--repo",
			tracker,
			"--state",
			"closed",
			"--search",
			search,
			"--limit",
			"1000",
			"--json",
			fields,
		],
		{},
		gh,
	);
	if (!Array.isArray(rows)) throw new Error("gh issue list: not an array");
	if (rows.length >= 1000)
		throw new Error(`${search}: 1000 results, search's cap: some unread`);
	return /** @type {import("./lib/lapse-check.js").ClosedIssue[]} */ (rows);
}

/**
 * @param {string} tracker
 * @param {{days: string[], start: string, end: string}} window
 */
function readClosed(tracker, window) {
	const issues = window.days.flatMap((day) =>
		listClosed(tracker, `closed:${day}`, FIELDS),
	);
	const last = window.days.at(-1) ?? "";
	const withComments = listClosed(
		tracker,
		`"Caused by" in:comments closed:${window.days[0]}..${last}`,
		`${FIELDS},comments`,
	);
	const byNumber = new Map(issues.map((i) => [i.number, i]));
	for (const i of withComments)
		if (byNumber.has(i.number)) byNumber.set(i.number, i);
	return [...byNumber.values()];
}

/**
 * @param {string} file
 * @returns {Record<string, import("./lib/lapse-check.js").Class>}
 */
function readClasses(file) {
	const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
		throw new Error(`${file}: not a JSON object of issue numbers`);
	return parsed;
}

/**
 * @param {{flags: Record<string, unknown>, root: string, json: boolean,
 *   nowMs: number, window: {start: string, end: string},
 *   issues: import("./lib/lapse-check.js").ClosedIssue[],
 *   candidates: import("./lib/lapse-check.js").Candidate[],
 *   cuts: import("./lib/lapse-check.js").Cut[],
 *   carried: Record<string, import("./lib/lapse-check.js").Class>,
 *   given: Record<string, import("./lib/lapse-check.js").Class>}} at
 * @returns {number}
 */
function record({
	flags,
	root,
	json,
	nowMs,
	window,
	issues,
	candidates,
	cuts,
	carried,
	given,
}) {
	const { classes, faults } = lapse.mergeClasses(candidates, carried, given);
	if (faults.length > 0) {
		writeFd(
			2,
			`measure-lapse-check: classify every candidate, and only those:\n${faults.map((f) => `- ${f}`).join("\n")}\n`,
		);
		return 2;
	}
	const { shas, unread } = lapse.readShadowLogs(cuts, root);
	for (const line of unread) writeFd(2, `shadow log unread: ${line}\n`);
	const row = lapse.buildRow({
		nowMs,
		window,
		closed: issues.length,
		candidates,
		classes,
		cuts,
		shadow: shas,
	});
	if ("--write" in flags)
		fs.appendFileSync(
			path.join(root, lapse.DATASET),
			`${JSON.stringify(row)}\n`,
		);
	writeFd(
		1,
		json ? `${JSON.stringify(row, null, 2)}\n` : lapse.buildRowText(row),
	);
	return unread.length === 0 ? 0 : 1;
}

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--now": "value",
			"--classified": "value",
			"--write": "boolean",
			"--json": "boolean",
			"--root": "value",
		},
	});
	const root = path.resolve(flagValue(flags, "--root") ?? hostRoot());
	const json = "--json" in flags;
	const classified = flagValue(flags, "--classified");
	if ("--write" in flags && classified === undefined) {
		writeFd(2, `measure-lapse-check: --write needs --classified.\n${USAGE}\n`);
		return 2;
	}
	const now = flagValue(flags, "--now");
	const nowMs = typeof now === "string" ? Date.parse(now) : clockNow();
	if (Number.isNaN(nowMs)) {
		writeFd(2, `measure-lapse-check: --now is not a date.\n${USAGE}\n`);
		return 2;
	}
	let issues;
	let cuts;
	let given;
	let carried;
	const window = lapse.windowOf(nowMs);
	try {
		const tracker = requireKey("tracker", { root });
		cuts = lapse.readCuts(root);
		given = classified === undefined ? null : readClasses(classified);
		carried = lapse.readNewestRow(root)?.classes ?? {};
		issues = readClosed(tracker, window);
	} catch (e) {
		writeFd(2, `measure-lapse-check: ${caught(e).message}\n`);
		return 1;
	}
	const candidates = lapse.filterCandidates(issues);
	if (given === null) {
		const report = { window, closed: issues.length, candidates, carried };
		writeFd(
			1,
			json
				? `${JSON.stringify(report, null, 2)}\n`
				: lapse.buildCandidatesText(report),
		);
		return 0;
	}
	return record({
		flags,
		root,
		json,
		nowMs,
		window,
		issues,
		candidates,
		cuts,
		carried,
		given,
	});
}

if (require.main === module) process.exitCode = main();
