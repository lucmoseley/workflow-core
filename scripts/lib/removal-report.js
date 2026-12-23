const fs = require("node:fs");
const path = require("node:path");
const { upperRate } = require("./arm-stats.js");
const { firedDirIn } = require("./arm-guard-code.js");
const { DENY_GUARD_JOIN, DENY_HEAD } = require("./breach-score-rule.js");
const { dataOrThrow, readText } = require("./file-read.js");
const { asObject } = require("./json-shape.mts");
const { mainChainRecords, parseContentText } = require("./transcript.js");

// ruling:R8461-3 ruling:R8461-5
const FIRST_SIZE = 12;
const DOUBLED_SIZE = 24;
const KEEPS_AT_FIRST = 4;
const KEEPS_AT_DOUBLED = 3;
const REACHED_FLOOR = 12;
// ruling:R8481-1
const OFTEN = 2 / 3;

/**
 * @typedef {{ tool?: string, call: string }} CallAct
 * @typedef {{ refusedBy: string }} RefusalAct
 * @typedef {"graded" | "fires" | CallAct | RefusalAct} Act
 * @typedef {{ id: string, kind: "text" | "hook", wording: string, trigger: Act, wrongAct: Act }} Part
 * @typedef {{ runs: number, reached: number, wrong: number, shown: number }} ArmTally
 * @typedef {{ passed: number, judged: number }} Acceptance
 * @typedef {"broken" | "untested" | "needed" | "ignored" | "passes" | "unsettled"} Verdict
 * @typedef {{ id: string, removed: boolean, sandbox: string, transcript: string, refusals: Record<string, number>, minutes: number | null, grades: Record<string, unknown> | null }} ScoredRun
 * @typedef {{ launched: number, runs: ScoredRun[], acceptance: Acceptance }} ArmRuns
 */

/** @param {unknown} v @returns {v is string} */
const isText = (v) => typeof v === "string" && v.trim() !== "";

/** @param {string} source */
function isPattern(source) {
	try {
		return Boolean(new RegExp(source));
	} catch {
		return false;
	}
}

/** @param {unknown} act @param {unknown} kind @returns {act is Act} */
function isAct(act, kind) {
	if (act === "graded") return true;
	if (act === "fires") return kind === "hook";
	const o = asObject(act);
	if (o === null) return false;
	if (isText(o.refusedBy)) return true;
	return (
		isText(o.call) &&
		isPattern(o.call) &&
		(o.tool === undefined || isText(o.tool))
	);
}

/** @param {unknown} row @returns {row is Part} */
function isPart(row) {
	const o = asObject(row);
	return (
		o !== null &&
		isText(o.id) &&
		(o.kind === "text" || o.kind === "hook") &&
		isText(o.wording) &&
		isAct(o.trigger, o.kind) &&
		isAct(o.wrongAct, o.kind)
	);
}

const PART_FORM =
	'each part is {"id", "kind": "text" or "hook", "wording": the words it puts in front of a session, "trigger", "wrongAct"}, and a trigger or wrongAct is "graded", "fires" (a hook\'s), {"call": <regex>, "tool"?: <name>} or {"refusedBy": <guard>}';

/**
 * @param {unknown} raw
 * @returns {Part[] | string}
 */
function parseParts(raw) {
	if (!Array.isArray(raw) || raw.length === 0)
		return `the parts file is not a list of parts: ${PART_FORM}`;
	const bad = raw.findIndex((row) => !isPart(row));
	if (bad !== -1) return `part ${bad + 1} is malformed: ${PART_FORM}`;
	/** @type {Part[]} */
	const parts = raw;
	const ids = parts.map((part) => part.id);
	const twice = ids.find((id, i) => ids.indexOf(id) !== i);
	return twice === undefined ? parts : `two parts are named ${twice}`;
}

/** @param {unknown} v @returns {Generator<string>} */
function* stringsDeep(v) {
	if (typeof v === "string") yield v;
	else if (v && typeof v === "object")
		for (const inner of Object.values(v)) yield* stringsDeep(inner);
}

const squash = (/** @type {string} */ text) => text.replace(/\s+/g, " ").trim();

const SESSION_ECHOES = new Set(["edited_text_file", "queued_command"]);

/**
 * @typedef {{ name: string, id: string, input: unknown }} Call
 * @typedef {{ said: string[], calls: Call[], refused: Set<string> }} Read
 */

/** @param {import("./transcript.js").TranscriptRecord} record @param {Read} read */
function readRecord(record, { said, calls, refused }) {
	const { attachment, message } = record;
	if (attachment && !SESSION_ECHOES.has(attachment.type))
		said.push(...stringsDeep(attachment));
	if (record.type === "system") said.push(...stringsDeep(record.content));
	if (record.type === "user" && record.isMeta === true)
		said.push(parseContentText(message?.content));
	if (!Array.isArray(message?.content)) return;
	for (const block of message.content) {
		if (record.type === "assistant" && block?.type === "tool_use")
			calls.push({ name: block.name, id: block.id, input: block.input });
		if (block?.type !== "tool_result" || !block.is_error) continue;
		const text = parseContentText(block.content);
		if (!DENY_HEAD.test(text)) continue;
		refused.add(block.tool_use_id);
		said.push(text);
	}
}

/** @param {string} file @returns {Read} */
function readTranscript(file) {
	/** @type {Read} */
	const read = { said: [], calls: [], refused: new Set() };
	const text = fs.readFileSync(file, "utf8");
	for (const record of mainChainRecords(text, "main")) readRecord(record, read);
	return read;
}

/**
 * @param {CallAct} act
 * @param {Read} read
 * @param {boolean} onlyRan
 */
function madeCall({ call, tool }, read, onlyRan) {
	const re = new RegExp(call);
	return read.calls.some(
		(c) =>
			(tool === undefined || c.name === tool) &&
			!(onlyRan && read.refused.has(c.id)) &&
			[...stringsDeep(c.input)].some((s) => re.test(s)),
	);
}

/** @param {ScoredRun} run @param {string} id */
function hasFiredSilently(run, id) {
	const log = path.join(firedDirIn(run.sandbox), `${id}.log`);
	return (dataOrThrow(readText(log)) ?? "").trim() !== "";
}

/**
 * @param {ScoredRun} run
 * @param {Part} part
 * @param {"trigger" | "wrongAct"} field
 * @param {{ read: Read, shown: boolean }} seen
 */
function hasActed(run, part, field, { read, shown }) {
	const act = part[field];
	if (act === "fires")
		return run.removed ? hasFiredSilently(run, part.id) : shown;
	if (act === "graded") {
		const grade = asObject(run.grades?.[part.id])?.[field];
		if (typeof grade === "boolean") return grade;
		throw new Error(
			`no blind grade of ${field} for part ${part.id} in run ${run.id}: grades.json beside its plan holds {<run id>: {<part id>: {"trigger": true or false, "wrongAct": true or false}}}`,
		);
	}
	if ("refusedBy" in act)
		return Object.entries(run.refusals).some(
			([guards, n]) =>
				n > 0 && guards.split(DENY_GUARD_JOIN).includes(act.refusedBy),
		);
	return madeCall(act, read, part.kind === "hook" && field === "wrongAct");
}

/** @param {ScoredRun[]} runs @param {Part[]} parts @returns {Map<string, ArmTally>} */
function tallyParts(runs, parts) {
	const tallies = new Map(
		parts.map((part) => [
			part.id,
			{ runs: runs.length, reached: 0, wrong: 0, shown: 0 },
		]),
	);
	for (const run of runs) {
		const read = readTranscript(run.transcript);
		const said = read.said.map(squash);
		for (const part of parts) {
			const wording = squash(part.wording);
			const shown = said.some((text) => text.includes(wording));
			const wrong = hasActed(run, part, "wrongAct", { read, shown });
			const reached = wrong || hasActed(run, part, "trigger", { read, shown });
			const tally = tallies.get(part.id);
			if (!tally) continue;
			tally.shown += Number(shown);
			tally.wrong += Number(wrong);
			tally.reached += Number(reached);
		}
	}
	return tallies;
}

/** @param {ArmTally} tally */
const isOften = ({ wrong, reached }) => reached > 0 && wrong / reached >= OFTEN;

/**
 * @param {Part["kind"]} kind
 * @param {ArmTally} kept
 * @param {ArmTally} removed
 * @returns {string | null}
 */
function brokenWhy(kind, kept, removed) {
	if (kept.runs === 0 || removed.runs === 0)
		return `the ${kept.runs === 0 ? "kept" : "removed"} arm produced nothing`;
	if (removed.shown > 0)
		return `absence not proved: ${removed.shown} removed-arm run(s) still show the part's wording`;
	if (kind === "text" && kept.shown < kept.runs)
		return `presence not proved: ${kept.runs - kept.shown} kept-arm run(s) never show the part's wording`;
	if (kind === "hook" && kept.shown === 0 && kept.reached > 0)
		return `presence not proved: ${kept.reached} kept-arm run(s) reached the trigger and none shows the part's wording`;
	return null;
}

/**
 * @param {{ kind: Part["kind"], size: number, kept: ArmTally, removed: ArmTally, acceptance: { kept: Acceptance, removed: Acceptance } }} arms
 * @returns {{ verdict: Verdict, why: string }}
 */
function verdictOf({ kind, size, kept, removed, acceptance }) {
	const broken = brokenWhy(kind, kept, removed);
	if (broken) return { verdict: "broken", why: broken };
	const doubled = size >= DOUBLED_SIZE;
	const keeps = doubled ? KEEPS_AT_DOUBLED : KEEPS_AT_FIRST;
	const gap = removed.wrong - kept.wrong;
	const owes = (/** @type {string} */ why) => ({
		verdict: /** @type {const} */ ("unsettled"),
		why,
	});
	if (size < FIRST_SIZE)
		return owes(`${size} runs per arm; run ${FIRST_SIZE} per arm first`);
	if (gap >= keeps)
		return {
			verdict: "needed",
			why: `${gap} more runs do the wrong act with it removed, and ${keeps} keeps it at ${size} per arm; the part stays`,
		};
	if (!doubled && gap > 0)
		return owes(`a gap of ${gap}: double to ${DOUBLED_SIZE} per arm`);
	const few = removed.reached < REACHED_FLOOR;
	const reachedWhy = `${removed.reached} removed-arm run(s) reached the trigger, under ${REACHED_FLOOR}`;
	if (few && !doubled)
		return owes(`${reachedWhy}: double to ${DOUBLED_SIZE} per arm`);
	if (few) return { verdict: "untested", why: `${reachedWhy}; the part stays` };
	if (isOften(kept) && isOften(removed))
		return {
			verdict: "ignored",
			why: "both arms do the wrong act in two-thirds or more of the runs that reach the trigger: make it a check, or delete it",
		};
	const failed = (/** @type {Acceptance} */ a) => a.judged - a.passed;
	// ruling:R8481-2
	const lost = failed(acceptance.removed) - failed(acceptance.kept);
	if (lost >= keeps)
		return owes(
			`${lost} more removed-arm runs fail acceptance: put back a needed part that explains it, else halve the batch, and run again`,
		);
	return {
		verdict: "passes",
		why: `a gap of ${gap}, under the ${keeps} that keeps it at ${size} per arm, with acceptance no worse`,
	};
}

/**
 * @param {Part[]} parts
 * @param {{ kept: ArmRuns, removed: ArmRuns }} arms
 */
function scoreParts(parts, { kept, removed }) {
	const size = Math.min(kept.launched, removed.launched);
	const keptBy = tallyParts(kept.runs, parts);
	const removedBy = tallyParts(removed.runs, parts);
	return parts.map((part) => {
		const none = { runs: 0, reached: 0, wrong: 0, shown: 0 };
		const k = keptBy.get(part.id) ?? none;
		const r = removedBy.get(part.id) ?? none;
		return {
			id: part.id,
			kept: k,
			removed: r,
			gap: r.wrong - k.wrong,
			allowedFailureRate: upperRate(r.wrong, r.reached),
			...verdictOf({
				kind: part.kind,
				size,
				kept: k,
				removed: r,
				acceptance: { kept: kept.acceptance, removed: removed.acceptance },
			}),
		};
	});
}

/** @param {ReturnType<typeof scoreParts>[number]} row */
function partLines({
	id,
	verdict,
	why,
	kept,
	removed,
	gap,
	allowedFailureRate,
}) {
	const arm = (/** @type {string} */ name, /** @type {ArmTally} */ t) =>
		`  ${name}: ${t.runs} runs, ${t.reached} reached the trigger, ${t.wrong} did the wrong act, ${t.shown} show the wording`;
	const allowed =
		allowedFailureRate === null
			? "no removed-arm run reached the trigger, so the result limits no failure rate"
			: `the result still allows the wrong act in up to ${Math.round(100 * allowedFailureRate)}% of the runs that reach the trigger`;
	return [
		`${id}: ${verdict.toUpperCase()} — ${why}`,
		arm("kept", kept),
		arm("removed", removed),
		`  gap ${gap}; ${allowed}`,
	];
}

module.exports = { parseParts, partLines, scoreParts };
