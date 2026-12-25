const fs = require("node:fs");
const {
	isMarkdown,
	parseGoverns,
	splitPath,
	writeGoverns,
} = require("./governs-list.mts");
const { entryIds, flagList, governsList } = require("./rulings-cli.mts");
const path = require("node:path");
const { hostRoot } = require("./host-root.js");
const { readJsonl } = require("./jsonl.js");
const { MARKERS_REL, markersDir } = require("./marker-root.js");
const { repoRoot } = require("./git.js");
const { requiredGroup } = require("./regex-group.mts");

const LEDGER = "delegated-decisions.jsonl";

const TEXT_FLAGS = [
	"--question",
	"--taken",
	"--runner-up",
	"--rung-rulings",
	"--rung-web",
	"--rung-subagent",
	"--reverse",
	"--governs",
];

const FLAGS = /** @type {Record<string, "value">} */ (
	Object.fromEntries(
		[
			...TEXT_FLAGS,
			"--taken-figure",
			"--runner-up-figure",
			"--still-caught",
			"--supersedes",
		].map((f) => [f, "value"]),
	)
);

/**
 * @typedef {{question: string,
 * taken: {option: string, figure: number},
 * runnerUp: {option: string, figure: number},
 * rungs: {rulings: string, web: string, subagent: string},
 * stillClose: boolean, reverse: string, governs?: string[],
 * supersedes?: string[], id?: string}} Entry
 */

/**
 * @param {string | undefined} raw
 */
function parseFigure(raw) {
	const m = /^\s*(\d{1,3})\s*%\s*$/.exec(raw ?? "");
	return m && Number(m[1]) <= 100 ? Number(m[1]) : null;
}

/** @param {string} element */
const endsOnBareNone = (element) =>
	/(?:^|,)\s*none$/.test(element) && !isMarkdown(splitPath(element).file);

/**
 * @param {Record<string, string | true>} flags
 * @param {string} root
 * @returns {{entry: Entry} | {faults: string[]}}
 */
function entryFrom(flags, root) {
	/** @param {string} flag */
	const text = (flag) => {
		const v = flags[flag];
		return typeof v === "string" ? v.trim() : "";
	};
	const faults = [];
	for (const flag of TEXT_FLAGS) {
		if (!text(flag)) faults.push(`${flag} is missing or empty`);
		else if (/[\r\n]/.test(text(flag)))
			faults.push(`${flag} spans more than one line`);
	}
	/** @param {string} flag */
	const percent = (flag) => {
		const value = parseFigure(text(flag));
		if (value === null) faults.push(`${flag} must be a percentage such as 70%`);
		return value ?? 0;
	};
	const taken = percent("--taken-figure");
	const runnerUp = percent("--runner-up-figure");
	const still = text("--still-caught");
	if (still !== "yes" && still !== "no")
		faults.push("--still-caught must be yes or no");
	const isNone = flagList(flags, "--governs").join() === "none";
	const governs = isNone ? [] : governsList(flags, root, faults);
	if (governs.some(endsOnBareNone))
		faults.push("--governs is none, or the paths the decision sets, not both");
	const supersedes = entryIds(flags, "--supersedes", faults);
	if (supersedes.length > 0 && isNone)
		faults.push(
			"--supersedes replaces an earlier decision or ruling, so the decision governs the paths it set, not none",
		);
	if (faults.length > 0) return { faults };
	return {
		entry: {
			question: text("--question"),
			taken: { option: text("--taken"), figure: taken },
			runnerUp: { option: text("--runner-up"), figure: runnerUp },
			rungs: {
				rulings: text("--rung-rulings"),
				web: text("--rung-web"),
				subagent: text("--rung-subagent"),
			},
			stillClose: still === "yes",
			reverse: text("--reverse"),
			governs,
			...(supersedes.length > 0 ? { supersedes } : {}),
		},
	};
}

const ID_LINES = /^- Id: (\S+)\r?$/gm;
const GOVERNS_LINE = /^- Governs: (.+?)\r?$/m;
const SUPERSEDES_LINE = /^- Supersedes: (.+?)\r?$/m;

/** @param {string} body */
const dropIdLine = (body) => body.replace(/^- Id: \S+\r?\n/m, "");

/** @param {string} body */
const parseIds = (body) =>
	[...body.matchAll(ID_LINES)].map((m) => requiredGroup(m, 1, ID_LINES));

/** @param {string} body */
const idIn = (body) => parseIds(body)[0] ?? null;

/**
 * @param {string} body
 * @param {RegExp} re
 * @param {(text: string) => string[]} split
 */
const parseList = (body, re, split) => {
	const m = re.exec(body);
	const v = m ? requiredGroup(m, 1, re).trim() : "none";
	return v === "none" ? [] : split(v);
};

/**
 * @param {string} body
 * @param {import("./governs-list.mts").WorkTree} tree
 */
const parseLists = (body, tree) => ({
	governs: parseList(body, GOVERNS_LINE, (v) => parseGoverns(v, tree)),
	supersedes: parseList(body, SUPERSEDES_LINE, (v) => v.split(/,\s*/)),
});

/** @param {Entry} e */
const renderComment = (e) =>
	[
		"**Delegated decision:**",
		"",
		...(e.id ? [`- Id: ${e.id}`] : []),
		`- Question: ${e.question}`,
		`- Taken: ${e.taken.option} — ${e.taken.figure}%`,
		`- Runner-up: ${e.runnerUp.option} — ${e.runnerUp.figure}%`,
		`- Rung 1, past rulings: ${e.rungs.rulings}`,
		`- Rung 2, web or vendor docs: ${e.rungs.web}`,
		`- Rung 3, fresh subagent: ${e.rungs.subagent}`,
		`- Still caught: ${e.stillClose ? "yes" : "no"}`,
		`- To reverse: ${e.reverse}`,
		`- Governs: ${e.governs?.length ? writeGoverns(e.governs) : "none"}`,
		...(e.supersedes ? [`- Supersedes: ${e.supersedes.join(", ")}`] : []),
		"",
	].join("\n");

/** @param {string} [host] */
const ledgerPath = (host = hostRoot()) =>
	path.join(markersDir(repoRoot(host) ?? host), LEDGER);

/**
 * @typedef {Entry & {at: string, repo: string, issue: number, comment: string,
 *   session: string | null}} LedgerLine
 */

/**
 * @typedef {{at: string | null}} Neighbour
 * @typedef {{before: Neighbour | null, after: Neighbour | null}} ZeroedRecord
 */

/**
 * @param {string} file
 * @returns {{lines: LedgerLine[], torn: number, zeroed: ZeroedRecord[]}}
 */
function readLedgerLines(file) {
	const read = readJsonl(file);
	if (!read) return { lines: [], torn: 0, zeroed: [] };
	/**
	 * @param {{row: Record<string, unknown>} | undefined} entry
	 * @returns {Neighbour | null}
	 */
	const writtenAt = (entry) => {
		if (entry === undefined) return null;
		return { at: typeof entry.row.at === "string" ? entry.row.at : null };
	};
	return {
		lines: /** @type {LedgerLine[]} */ (read.rows),
		torn: read.bad.length,
		zeroed: read.zeroed.map((line) => ({
			before: writtenAt(read.entries.findLast((e) => e.line < line)),
			after: writtenAt(read.entries.find((e) => e.line >= line)),
		})),
	};
}

/** @param {string} root */
const readLedger = (root) =>
	readLedgerLines(path.join(root, MARKERS_REL, LEDGER));

/**
 * @param {string} file
 * @param {string} commentUrl
 */
const hasEntry = (file, commentUrl) =>
	readLedgerLines(file).lines.some((line) => line.comment === commentUrl);

/**
 * @param {string} file
 * @param {object} line
 */
const appendEntry = (file, line) =>
	fs.appendFileSync(file, `${JSON.stringify(line)}\n`);

module.exports = {
	FLAGS,
	appendEntry,
	dropIdLine,
	entryFrom,
	hasEntry,
	idIn,
	parseIds,
	parseLists,
	ledgerPath,
	readLedger,
	readLedgerLines,
	renderComment,
};
