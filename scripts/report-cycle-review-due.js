#!/usr/bin/env node

const fs = require("node:fs");
const { buildLineRe } = require("./lib/marker-line.js");
const { scriptPath } = require("./lib/script-path.js");
const path = require("node:path");
const { writeFd } = require("./lib/write-fd.js");
const { parseOrExit } = require("./lib/cli-args");
const { hostRoot } = require("./lib/host-root");
const { requiredGroup } = require("./lib/regex-group.mts");
const { fileOrRefresh } = require("./lib/tracking-issue");
const {
	cycleLogPath,
	exitUnlessModule,
} = require("./lib/workflow-core-config");
const { takesLabel } = require("./lib/takes-label");

const TITLE = "90-day cycle review due";
const LABEL = takesLabel("wayfinder");
const AREA = "Strategy & Brand";

/** @typedef {{ n: number, start: string, end: string, status: string, heading: string }} Cycle */
/** @typedef {{ since: string, reask: string, round: string }} Pause */
/** @typedef {{ cycles: Cycle[], pause: Pause | null }} CycleLog */

const HEADING =
	/^## Cycle (\d+) — (\d{4}-\d{2}-\d{2}) (?:→|->) (\d{4}-\d{2}-\d{2})\s*$/;
const STATUS = buildLineRe("Status", "(open|closed)\\b");
const PAUSED = buildLineRe(
	"Paused",
	String.raw`(?<=\*\* )(\d{4}-\d{2}-\d{2}) — re-ask (\d{4}-\d{2}-\d{2}) — ((?:[\w.-]+(?:\/[\w.-]+)?)?#\d+ Q\d+)\s*$`,
	"",
);
const PAUSED_SPELLING =
	'"**Paused:** YYYY-MM-DD — re-ask YYYY-MM-DD — <owner>#<n> Q<k>"';

/**
 * @param {string} text
 * @param {string} logPath
 * @returns {CycleLog}
 */
function parseCycles(text, logPath) {
	const lines = text.split("\n");
	/** @type {Cycle[]} */
	const cycles = [];
	/** @type {Pause | null} */
	let pause = null;
	let fenced = false;
	let inCycle = false;
	for (const [i, line] of lines.entries()) {
		if (line.startsWith("```")) {
			fenced = !fenced;
			continue;
		}
		if (fenced) continue;
		if (line.startsWith("## ")) inCycle = /^## Cycle\b/.test(line);
		if (line.startsWith("**Paused:**")) {
			pause = pauseOf(line, { logPath, inCycle, seen: pause });
			continue;
		}
		if (inCycle && line.startsWith("## "))
			cycles.push(cycleAt(line, lines, i, logPath));
	}
	return { cycles, pause };
}

/**
 * @param {string} line
 * @param {string[]} lines
 * @param {number} i
 * @param {string} logPath
 * @returns {Cycle}
 */
function cycleAt(line, lines, i, logPath) {
	const m = HEADING.exec(line);
	if (!m)
		throw new Error(
			`${logPath}: "${line.trim()}" is not a readable cycle heading. Spell it "## Cycle <n> — YYYY-MM-DD → YYYY-MM-DD".`,
		);
	const next = lines.findIndex((l, j) => j > i && l.startsWith("## "));
	const section = lines
		.slice(i + 1, next === -1 ? lines.length : next)
		.join("\n");
	const status = STATUS.exec(section);
	if (!status)
		throw new Error(
			`${logPath}: "${line.trim()}" carries no "**Status:** open" or "**Status:** closed" line.`,
		);
	return {
		n: Number(requiredGroup(m, 1, HEADING)),
		start: requiredGroup(m, 2, HEADING),
		end: requiredGroup(m, 3, HEADING),
		status: requiredGroup(status, 1, STATUS),
		heading: line.trim(),
	};
}

/**
 * @param {string} line
 * @param {{ logPath: string, inCycle: boolean, seen: Pause | null }} at
 * @returns {Pause}
 */
function pauseOf(line, { logPath, inCycle, seen }) {
	const where = `${logPath}: "${line.trim()}"`;
	if (seen)
		throw new Error(
			`${where} is a second pause line. Keep one, spelled ${PAUSED_SPELLING}.`,
		);
	if (inCycle)
		throw new Error(
			`${where} sits inside a cycle section. Move it outside every "## Cycle" section, spelled ${PAUSED_SPELLING}.`,
		);
	const m = PAUSED.exec(line);
	if (!m)
		throw new Error(
			`${where} is not a readable pause line. Spell it ${PAUSED_SPELLING}.`,
		);
	const since = requiredGroup(m, 1, PAUSED);
	const reask = requiredGroup(m, 2, PAUSED);
	for (const d of [since, reask])
		if (!isCalendarDate(d))
			throw new Error(`${where} names ${d}, which is no calendar date.`);
	if (reask <= since)
		throw new Error(
			`${where} sets its re-ask date ${reask} no later than its pause date ${since}.`,
		);
	return { since, reask, round: requiredGroup(m, 3, PAUSED) };
}

/** @param {string} d */
const isCalendarDate = (d) => {
	const t = Date.parse(`${d}T00:00:00Z`);
	return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/**
 * @typedef {{ kind: "empty" | "undeclared" | "paused" | "contradicted" | "ambiguous" | "due" | "current", open: Cycle[], pause: Pause | null }} Verdict
 */

/**
 * @param {CycleLog} log
 * @param {string} today
 * @returns {Verdict}
 */
function verdict({ cycles, pause }, today) {
	if (cycles.length === 0) return { kind: "empty", open: [], pause };
	const open = cycles.filter((c) => c.status === "open");
	const [only, ...more] = open;
	if (only === undefined)
		return {
			kind: pause && today < pause.reask ? "paused" : "undeclared",
			open,
			pause,
		};
	if (pause) return { kind: "contradicted", open, pause };
	if (more.length > 0) return { kind: "ambiguous", open, pause };
	return { kind: only.end < today ? "due" : "current", open, pause };
}

/**
 * @param {Verdict} v
 * @returns {Pause}
 */
function solePause(v) {
	if (v.pause === null)
		throw new Error(`a ${v.kind} verdict carries no pause line`);
	return v.pause;
}

/**
 * @param {Verdict} v
 * @returns {Cycle}
 */
function soleOpen(v) {
	const [c] = v.open;
	if (c === undefined)
		throw new Error(`a ${v.kind} verdict carries no open cycle`);
	return c;
}

/**
 * @param {Verdict} v
 * @param {string} today
 * @param {string} logPath
 */
function body(v, today, logPath) {
	const head = [
		"Filed automatically by `scripts/report-cycle-review-due.js`, from the",
		"daily repo-checks run at session start, which rewrites this body each day the condition still stands.",
		"**Edit it by hand and the next run silently overwrites it** —",
		"`issue-body.js replace` only refuses a write landing during the call itself,",
		"not a hand edit sitting between runs — so put anything you want kept in a",
		"comment.",
		"",
	];

	/** @type {string[]} */
	let what;
	if (v.kind === "undeclared") {
		what = [
			"## No 90-day cycle is declared",
			"",
			`As of ${today}, \`${logPath}\` carries no section marked \`**Status:** open\`.`,
			"",
			"An undeclared cycle is the failure mode the ritual exists to catch, so this",
			"files rather than staying silent. Declare one: copy the template in",
			`\`${logPath}\` §Declaring a cycle, fill in the single traction goal and the`,
			"predictions with their confidence bands, and commit it **before** the start date.",
			"The commit is the pre-registration; that is the whole mechanism.",
			...(v.pause
				? [
						"",
						`The founder paused the business on ${v.pause.since}, and ${v.pause.round} set ${v.pause.reask} to ask whether it has resumed. Ask once: on a yes, declare the cycle and delete the \`**Paused:**\` line in the same commit; on a no, replace its re-ask date and round with the date the answer sets and the round that asked.`,
					]
				: []),
		];
	} else if (v.kind === "paused") {
		const p = solePause(v);
		what = [
			"## The business is paused",
			"",
			`**Gated until:** ${p.reask} — the founder paused the business on ${p.since}; ask whether it has resumed on this date`,
			`**Gate basis:** re-ask date ${p.reask} set by the founder at ${p.round}`,
			"",
			`\`${logPath}\` declares no open cycle and carries the founder's \`**Paused:**\` line.`,
			"To end the pause sooner, declare a cycle and delete that line in the same commit.",
		];
	} else if (v.kind === "contradicted") {
		const p = solePause(v);
		what = [
			"## A cycle is open while the business is marked paused",
			"",
			`\`${logPath}\` marks the business paused since ${p.since} (re-ask ${p.reask}, ${p.round}), and has ${v.open.length === 1 ? "a section" : `${v.open.length} sections`} marked \`**Status:** open\`:`,
			"",
			...v.open.map((c) => `- ${c.heading}`),
			"",
			"If the business has resumed, delete the `**Paused:**` line;",
			"if it is paused, close the open cycle.",
		];
	} else if (v.kind === "ambiguous") {
		what = [
			"## More than one cycle is marked open",
			"",
			`\`${logPath}\` has ${v.open.length} sections marked \`**Status:** open\`:`,
			"",
			...v.open.map((c) => `- ${c.heading}`),
			"",
			"Exactly one cycle runs at a time. Close the finished one — set its",
			"`**Status:** closed` and fill its review — so the trigger can read an end date.",
		];
	} else {
		const c = soleOpen(v);
		what = [
			`## Cycle ${c.n} ended ${c.end}`,
			"",
			`Declared ${c.start} → ${c.end}; today is ${today}.`,
			"",
			"## What to do",
			"",
			"Hold the review against the **committed** declaration, at the 20/80 split mantahostels#942",
			"(the ticket that adopted the rhythm) set: 20% reporting progress, 80%",
			"interrogating the persevere / pivot / repeat call.",
			"",
			"1. Print predicted against actual, per outcome. The gap is the learning.",
			"2. State the persevere / pivot / repeat call and why.",
			"3. Check mantahostels#939's trigger (the ticket that settled the traction ramp): two",
			"   consecutive missed rungs oblige a recorded persevere / pivot / revise-MSC",
			"   decision. This ritual adds no second trigger.",
			`4. Write the review into cycle ${c.n}'s section, set \`**Status:** closed\`, and`,
			"   declare the next cycle before it starts.",
			"",
			"Do not retro-edit the declaration. It is worth reading only because it was fixed",
			"before the data arrived.",
		];
	}

	return [
		...head,
		...what,
		"",
		"This issue stays open until the condition clears. While it is open the daily",
		"repo-checks run at session start refreshes this body and files nothing new, so",
		"there is one issue however long the debt runs.",
	].join("\n");
}

/** @param {Verdict["kind"]} kind */
const filesNothing = (kind) => kind === "current" || kind === "empty";

/** @type {Record<string, string>} */
const HEADLINE = {
	due: "Cycle review due",
	ambiguous: "Cycle log is ambiguous",
	contradicted: "Cycle log contradicts its pause line",
	paused: "Business paused",
	undeclared: "No cycle declared",
};

function main() {
	parseOrExit(process.argv.slice(2), {
		usage: [
			`usage: node ${scriptPath("report-cycle-review-due.js")}`,
			"",
			"Files or refreshes the 90-day cycle review issue from the cycle log.",
			`A paused business carries one line outside every cycle section: ${PAUSED_SPELLING},`,
			"the round being the founder question round that set the re-ask date. Until",
			"that date the issue stays open but gated; the commit declaring the next cycle",
			'deletes the line, and a "not yet" replaces its date and round with the new ones.',
		].join("\n"),
	});
	exitUnlessModule("governance");
	const logPath = cycleLogPath();
	const file = path.join(hostRoot(), logPath);
	if (!fs.existsSync(file)) {
		writeFd(2, `SKIP: no cycle log at ${logPath} yet — nothing to be due.\n`);
		return;
	}

	const today = (process.env.CYCLE_TODAY || new Date().toISOString()).slice(
		0,
		10,
	);
	const v = verdict(parseCycles(fs.readFileSync(file, "utf8"), logPath), today);

	if (v.kind === "empty") {
		writeFd(2, `SKIP: ${logPath} declares no cycle yet — nothing to be due.\n`);
		return;
	}

	if (v.kind === "current") {
		const c = soleOpen(v);
		writeFd(
			1,
			`Cycle ${c.n} runs to ${c.end} — nothing to file (today ${today}).\n`,
		);
		return;
	}

	writeFd(
		1,
		`${HEADLINE[v.kind]}. ${
			fileOrRefresh({
				title: TITLE,
				label: LABEL,
				labels: [LABEL, AREA],
				body: body(v, today, logPath),
			}).text
		}\n`,
	);
}

if (require.main === module) main();

module.exports = {
	TITLE,
	LABEL,
	parseCycles,
	verdict,
	filesNothing,
};
