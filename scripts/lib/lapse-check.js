// #8064
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { parseCauseShas } = require("./cause-line.js");
const { readJsonl } = require("./jsonl.js");

// measured, #7947: 35 escapes in 2,750 closes, 15 Nov–15 Dec 2026
const BASELINE_PER_100 = 1.3;
// ruled, #7947 Q1
const BUDGET_PER_100 = 3;
const WINDOW_DAYS = 28;
// guess, #7952
const RESCORE_FACTOR = 2;
const DAY_MS = 86_400_000;

const DATASET = "docs/data/lapse-check.jsonl";
const CUTS = "docs/data/cuts.json";

// measured, #8064: keeps 32 of #7947's 35 escapes, about 24 candidates a week
const RED_MAIN =
	/\bred (?:on )?`?main\b|`?\bmain`?(?:'s scheduled (?:full[- ])?suite)? is red\b|\bsuite red\b|\bfails on `?main\b|\bred (?:scheduled )?sweep\b|\bsweep (?:is |went )?red\b/i;
const REGRESSION =
	/\bregress(?:ion|ed|es)\b|\bsince `?[0-9a-f]{7,40}\b|\blanded in `?[0-9a-f]{7,40}\b/i;
// #7947
const EXCLUDED = [
	/\bcensus\b/i,
	/^Unwind\b/i,
	/dropped by the queue lander/i,
	/^Fix the #\d+ review findings/i,
];

/**
 * @typedef {{number: number, title: string, body?: string | null,
 *   closedAt: string, comments?: {body?: string | null}[]}} ClosedIssue
 * @typedef {{number: number, title: string, closedAt: string,
 *   signals: string[], causedBy: string[]}} Candidate
 * @typedef {{escape: boolean, founderReaching?: boolean,
 *   outsideVisible?: boolean}} Class
 * @typedef {{id: string, ticket: number, cutAt: string, shadowLog: string,
 *   predictedPer100: number, restoredAt?: string | null}} Cut
 * @typedef {{issue: number, causedBy: string[], cuts: string[],
 *   founderReaching: boolean, outsideVisible: boolean}} Escape
 * @typedef {{kind: "over-budget" | "severe" | "rescore", cut: string | null,
 *   act: string}} Reading
 * @typedef {{date: string, window: {start: string, end: string},
 *   closed: number, candidates: number, escapes: number,
 *   founderReaching: number, per100: number | null, baseline: number,
 *   budget: number, escapeList: Escape[], readings: Reading[],
 *   classes: Record<string, Class>}} Row
 */

/**
 * @param {number} nowMs
 * @returns {{start: string, end: string, days: string[]}}
 */
function windowOf(nowMs) {
	const endMs = Math.floor(nowMs / DAY_MS) * DAY_MS;
	const days = Array.from({ length: WINDOW_DAYS }, (_, i) =>
		new Date(endMs - (WINDOW_DAYS - i) * DAY_MS).toISOString().slice(0, 10),
	);
	return {
		start: new Date(endMs - WINDOW_DAYS * DAY_MS).toISOString(),
		end: new Date(endMs).toISOString(),
		days,
	};
}

/**
 * @param {ClosedIssue} issue
 * @returns {Candidate | null}
 */
function judgeIssue(issue) {
	const body = issue.body ?? "";
	const causedBy = [
		...new Set([
			...parseCauseShas(body),
			...(issue.comments ?? []).flatMap((c) => parseCauseShas(c.body ?? "")),
		]),
	];
	if (EXCLUDED.some((x) => x.test(issue.title))) return null;
	const head = `${issue.title}\n${body}`;
	const signals = [
		...(causedBy.length > 0 ? ["caused-by"] : []),
		...(RED_MAIN.test(head) ? ["red-main"] : []),
		...(REGRESSION.test(head) ? ["regression"] : []),
	];
	return signals.length === 0
		? null
		: {
				number: issue.number,
				title: issue.title,
				closedAt: issue.closedAt,
				signals,
				causedBy,
			};
}

/**
 * @param {ClosedIssue[]} issues
 * @returns {Candidate[]}
 */
const filterCandidates = (issues) =>
	issues
		.flatMap((i) => {
			const c = judgeIssue(i);
			return c === null ? [] : [c];
		})
		.sort((a, b) => a.number - b.number);

/**
 * @param {string} a
 * @param {string} b
 */
const isSameSha = (a, b) => a.startsWith(b) || b.startsWith(a);

/**
 * @param {string} file
 * @param {string} root
 */
const resolveLog = (file, root) =>
	file.startsWith("~/")
		? path.join(os.homedir(), file.slice(2))
		: path.resolve(root, file);

/**
 * @param {Cut[]} cuts
 * @param {string} root
 * @returns {{shas: Map<string, string[]>, unread: string[]}}
 */
function readShadowLogs(cuts, root) {
	/** @type {Map<string, string[]>} */
	const shas = new Map();
	/** @type {string[]} */
	const unread = [];
	for (const cut of cuts) {
		const file = resolveLog(cut.shadowLog, root);
		let log;
		try {
			log = readJsonl(file);
		} catch (e) {
			unread.push(`${cut.id}: ${String(e)}`);
			continue;
		}
		if (log === null) unread.push(`${cut.id}: no shadow log at ${file}`);
		shas.set(
			cut.id,
			(log?.rows ?? []).flatMap((r) =>
				typeof r.sha === "string" ? [r.sha.toLowerCase()] : [],
			),
		);
	}
	return { shas, unread };
}

/**
 * @param {string} root
 * @returns {Cut[]}
 */
function readCuts(root) {
	const file = path.join(root, CUTS);
	const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
	if (!Array.isArray(parsed)) throw new Error(`${CUTS} is not a JSON array`);
	return /** @type {Cut[]} */ (parsed);
}

/**
 * @param {string[]} causedBy
 * @param {Map<string, string[]>} shadow
 * @returns {string[]}
 */
const traceCuts = (causedBy, shadow) =>
	[...shadow]
		.filter(([, logged]) =>
			causedBy.some((s) => logged.some((l) => isSameSha(s.toLowerCase(), l))),
		)
		.map(([id]) => id);

/**
 * @param {Candidate[]} candidates
 * @param {Record<string, Class>} carried
 * @param {Record<string, Class>} given
 * @returns {{classes: Record<string, Class>, faults: string[]}}
 */
function mergeClasses(candidates, carried, given) {
	const known = new Set(candidates.map((c) => String(c.number)));
	/** @type {Record<string, Class>} */
	const classes = {};
	for (const n of known) {
		const cls = given[n] ?? carried[n];
		if (cls !== undefined) classes[n] = cls;
	}
	return {
		classes,
		faults: [
			...candidates
				.filter((c) => typeof classes[String(c.number)]?.escape !== "boolean")
				.map((c) => `#${c.number} is not classified`),
			...Object.keys(given)
				.filter((n) => !known.has(n))
				.map((n) => `#${n} is classified but is no candidate`),
		],
	};
}

/**
 * @param {{escapes: Escape[], closed: number, cuts: Cut[]}} at
 * @returns {Reading[]}
 */
function judgeReadings({ escapes, closed, cuts }) {
	const active = cuts
		.filter((c) => !c.restoredAt)
		.sort((a, b) => Date.parse(b.cutAt) - Date.parse(a.cutAt));
	const per100 = closed === 0 ? 0 : (escapes.length / closed) * 100;
	/** @type {Reading[]} */
	const readings = [];
	if (per100 > BASELINE_PER_100 + BUDGET_PER_100) {
		const [latest] = active;
		readings.push({
			kind: "over-budget",
			cut: latest?.id ?? null,
			act:
				latest === undefined
					? `${round(per100)} per 100 is over the ${BASELINE_PER_100 + BUDGET_PER_100} budget with no cut in force: file a ticket on the cause`
					: `${round(per100)} per 100 is over the ${BASELINE_PER_100 + BUDGET_PER_100} budget: put back ${latest.id} (#${latest.ticket}), the most recent cut (R7947-1)`,
		});
	}
	for (const cut of active) {
		const traced = escapes.filter((e) => e.cuts.includes(cut.id));
		const severe = traced.filter((e) => e.outsideVisible);
		if (severe.length > 0)
			readings.push({
				kind: "severe",
				cut: cut.id,
				act: `put back ${cut.id} (#${cut.ticket}) at once: hard-to-undo or outside-visible escape ${severe.map((e) => `#${e.issue}`).join(", ")} traces to it`,
			});
		const rate = closed === 0 ? 0 : (traced.length / closed) * 100;
		if (rate > RESCORE_FACTOR * cut.predictedPer100)
			readings.push({
				kind: "rescore",
				cut: cut.id,
				act: `re-score ${cut.id} (#${cut.ticket}) at once by the verdict rule (#7947): ${traced.length} traced escapes, ${round(rate)} per 100 against ${RESCORE_FACTOR} × its predicted ${cut.predictedPer100}`,
			});
	}
	return readings;
}

/** @param {number} n */
const round = (n) => Math.round(n * 100) / 100;

/**
 * @param {{nowMs: number, window: {start: string, end: string}, closed: number,
 *   candidates: Candidate[], classes: Record<string, Class>, cuts: Cut[],
 *   shadow: Map<string, string[]>}} at
 * @returns {Row}
 */
function buildRow({
	nowMs,
	window,
	closed,
	candidates,
	classes,
	cuts,
	shadow,
}) {
	const escapes = candidates
		.filter((c) => classes[String(c.number)]?.escape === true)
		.map((c) => {
			const cls = /** @type {Class} */ (classes[String(c.number)]);
			return {
				issue: c.number,
				causedBy: c.causedBy,
				cuts: traceCuts(c.causedBy, shadow),
				founderReaching: cls.founderReaching === true,
				outsideVisible: cls.outsideVisible === true,
			};
		});
	return {
		date: new Date(nowMs).toISOString().slice(0, 10),
		window: { start: window.start, end: window.end },
		closed,
		candidates: candidates.length,
		escapes: escapes.length,
		founderReaching: escapes.filter((e) => e.founderReaching).length,
		per100: closed === 0 ? null : round((escapes.length / closed) * 100),
		baseline: BASELINE_PER_100,
		budget: BUDGET_PER_100,
		escapeList: escapes,
		readings: judgeReadings({ escapes, closed, cuts }),
		classes,
	};
}

/**
 * @param {{window: {start: string, end: string}, closed: number,
 *   candidates: Candidate[], carried: Record<string, Class>}} at
 */
function buildCandidatesText({ window, closed, candidates, carried }) {
	const fresh = candidates.filter((c) => !(String(c.number) in carried));
	return [
		`Lapse check, ${window.start.slice(0, 10)} → ${window.end.slice(0, 10)} (${WINDOW_DAYS} days): ${closed} closed tickets, ${candidates.length} candidates, ${fresh.length} not classified by the last weekly row:`,
		"",
		...fresh.map(
			(c) =>
				`- #${c.number} [${c.signals.join(", ")}]${c.causedBy.length === 0 ? "" : ` caused by ${c.causedBy.join(", ")}`} — ${c.title}`,
		),
		"",
	].join("\n");
}

/** @param {Row} row */
const buildRowText = (row) =>
	[
		`Escapes: ${row.escapes} in ${row.closed} closed = ${row.per100 ?? "n/a"} per 100 (baseline ${row.baseline}, budget ${round(row.baseline + row.budget)}).`,
		`Founder-reaching: ${row.founderReaching}.`,
		"",
		...row.escapeList.map(
			(e) =>
				`- #${e.issue} — ${e.cuts.length === 0 ? "no cut traced" : `traced to ${e.cuts.join(", ")}`}${e.outsideVisible ? " — hard to undo or outside-visible" : ""}${e.founderReaching ? " — reached the founder" : ""}`,
		),
		"",
		"Readings:",
		...(row.readings.length === 0
			? ["- none: every cut stays"]
			: row.readings.map((r) => `- ${r.kind}: ${r.act}`)),
		"",
	].join("\n");

/**
 * @param {Row} row
 * @param {number} nowMs
 */
function buildMorningLine(row, nowMs) {
	const age = Math.floor((nowMs - Date.parse(row.window.end)) / DAY_MS);
	return `${row.per100 ?? "n/a"} escapes per 100 closed tickets over the 4 weeks to ${row.window.end.slice(0, 10)} (${row.escapes} in ${row.closed}), against the ${row.baseline} baseline and the ${round(row.baseline + row.budget)} budget; ${row.founderReaching} reached you.${age > 7 ? ` The weekly row is ${age} days old.` : ""}${row.readings.length === 0 ? "" : ` Put back or re-scored: ${row.readings.map((r) => r.cut ?? r.kind).join(", ")}.`}`;
}

/**
 * @param {string} root
 * @returns {Row | null}
 */
function readNewestRow(root) {
	const rows = readJsonl(path.join(root, DATASET))?.rows ?? [];
	return /** @type {Row | undefined} */ (rows.at(-1)) ?? null;
}

module.exports = {
	BASELINE_PER_100,
	BUDGET_PER_100,
	CUTS,
	DATASET,
	WINDOW_DAYS,
	buildCandidatesText,
	buildMorningLine,
	buildRow,
	buildRowText,
	filterCandidates,
	mergeClasses,
	readCuts,
	readNewestRow,
	readShadowLogs,
	windowOf,
};
