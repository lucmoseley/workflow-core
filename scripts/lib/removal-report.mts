import fs from "node:fs";
import path from "node:path";
import { firedDirIn } from "./arm-guard-code.mts";
import { DENY_GUARD_JOIN, DENY_HEAD } from "./breach-score-rule.js";
import { clopperPearsonCeiling } from "./clopper-pearson.mts";
import { dataOrThrow, readText } from "./file-read.js";
import { asObject } from "./json-shape.mts";
import { isPattern } from "./regex-group.mts";
import type { TranscriptRecord } from "./transcript.js";
import { mainChainRecords, parseContentText } from "./transcript.js";

// ruling:R8461-3 ruling:R8461-5
const FIRST_SIZE = 12; // ruling:R8461-5
const DOUBLED_SIZE = 24; // ruling:R8461-5
const KEEPS_AT_FIRST = 4; // ruling:R8461-3
const KEEPS_AT_DOUBLED = 3; // ruling:R8461-3
const REACHED_FLOOR = 12;
// ruling:R8481-1
const OFTEN = 2 / 3; // ruling:R8481-1
// guess, workflow-core#8461
const CONFIDENCE = 0.95;

interface CallAct {
	tool?: string;
	call: string;
}
type Act = "graded" | "fires" | CallAct | { refusedBy: string };
type Kind = "text" | "hook";

export interface Part {
	id: string;
	kind: Kind;
	wording: string;
	trigger: Act;
	wrongAct: Act;
}

interface ArmTally {
	runs: number;
	reached: number;
	wrong: number;
	shown: number;
	ungraded: number;
}

interface Acceptance {
	passed: number;
	judged: number;
}

type Verdict =
	| "broken"
	| "unsettled"
	| "untested"
	| "needed"
	| "ignored"
	| "passes";

export interface ScoredRun {
	id: string;
	task: string;
	removed: boolean;
	sandbox: string;
	transcript: string;
	refusals: Record<string, number>;
	minutes: number | null;
	grades: Record<string, unknown> | null;
}

export interface ArmRuns {
	launched: number;
	scored: number;
	runs: ScoredRun[];
	acceptance: Acceptance;
}

type ByArm<T> = Record<"kept" | "removed", T>;

const isText = (v: unknown): v is string =>
	typeof v === "string" && v.trim() !== "";

function isAct(act: unknown, kind: Kind): act is Act {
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

function isPart(row: unknown): row is Part {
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

export function parseParts(raw: unknown): Part[] | string {
	if (!Array.isArray(raw) || raw.length === 0)
		return `the parts file is not a list of parts: ${PART_FORM}`;
	const bad = raw.findIndex((row) => !isPart(row));
	if (bad !== -1) return `part ${bad + 1} is malformed: ${PART_FORM}`;
	const parts = raw.filter(isPart);
	const ids = parts.map((part) => part.id);
	const twice = ids.find((id, i) => ids.indexOf(id) !== i);
	return twice === undefined ? parts : `two parts are named ${twice}`;
}

function* stringsDeep(v: unknown): Generator<string> {
	if (typeof v === "string") yield v;
	else if (v && typeof v === "object")
		for (const inner of Object.values(v)) yield* stringsDeep(inner);
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

const SESSION_ECHOES = new Set(["edited_text_file", "queued_command"]);

interface Read {
	said: string[];
	calls: { name: string; id: string; input: unknown }[];
	refused: Set<string>;
}

function collectRecord(
	record: TranscriptRecord,
	{ said, calls, refused }: Read,
) {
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

function readTranscript(file: string): Read {
	const read: Read = { said: [], calls: [], refused: new Set() };
	const text = fs.readFileSync(file, "utf8");
	for (const record of mainChainRecords(text, "main"))
		collectRecord(record, read);
	return read;
}

function hasCalled({ call, tool }: CallAct, read: Read, onlyRan: boolean) {
	const re = new RegExp(call);
	return read.calls.some(
		(c) =>
			(tool === undefined || c.name === tool) &&
			!(onlyRan && read.refused.has(c.id)) &&
			[...stringsDeep(c.input)].some((s) => re.test(s)),
	);
}

function hasFiredSilently(run: ScoredRun, id: string) {
	const log = path.join(firedDirIn(run.sandbox), `${id}.log`);
	return (dataOrThrow(readText(log)) ?? "").trim() !== "";
}

function hasActed(
	run: ScoredRun,
	part: Part,
	field: "trigger" | "wrongAct",
	{ read, shown }: { read: Read; shown: boolean },
): boolean | null {
	const act = part[field];
	if (act === "fires")
		return run.removed ? hasFiredSilently(run, part.id) : shown;
	if (act === "graded") {
		const grade = asObject(run.grades?.[part.id])?.[field];
		return typeof grade === "boolean" ? grade : null;
	}
	if ("refusedBy" in act)
		return Object.entries(run.refusals).some(
			([guards, n]) =>
				n > 0 && guards.split(DENY_GUARD_JOIN).includes(act.refusedBy),
		);
	return hasCalled(act, read, part.kind === "hook" && field === "wrongAct");
}

function buildRunReaders(runs: ScoredRun[]) {
	return runs.map((run) => {
		const read = readTranscript(run.transcript);
		const said = read.said.map(squash);
		return (part: Part) => {
			const wording = squash(part.wording);
			const shown = said.some((text) => text.includes(wording));
			const wrong = hasActed(run, part, "wrongAct", { read, shown });
			const reached = wrong || hasActed(run, part, "trigger", { read, shown });
			return {
				shown,
				wrong: wrong === true,
				reached: reached === true,
				ungraded: wrong === null || reached === null,
			};
		};
	});
}

function buildTally(
	part: Part,
	readers: ReturnType<typeof buildRunReaders>,
): ArmTally {
	const seen = readers.map((readPart) => readPart(part));
	return {
		runs: seen.length,
		reached: seen.filter((s) => s.reached).length,
		wrong: seen.filter((s) => s.wrong).length,
		shown: seen.filter((s) => s.shown).length,
		ungraded: seen.filter((s) => s.ungraded).length,
	};
}

export const upperRate = (hits: number, n: number) =>
	n === 0 ? null : clopperPearsonCeiling(hits, n, CONFIDENCE);

const isOften = ({ wrong, reached }: ArmTally) =>
	reached > 0 && wrong / reached >= OFTEN;

function brokenWhy({ kind, scored, tally: { kept, removed } }: Batch) {
	if (scored.kept === 0) return "the kept arm produced nothing";
	if (scored.removed === 0) return "the removed arm produced nothing";
	if (removed.shown > 0)
		return `absence not proved: ${removed.shown} removed-arm run(s) still show the part's wording`;
	if (kind === "text" && kept.shown < kept.runs)
		return `presence not proved: ${kept.runs - kept.shown} kept-arm run(s) never show the part's wording`;
	const reached = kept.reached + removed.reached;
	if (kind === "hook" && kept.shown === 0 && reached > 0)
		return `presence not proved: ${reached} run(s) reached the trigger and no kept-arm run shows the part's wording`;
	return null;
}

interface Batch {
	kind: Kind;
	scored: ByArm<number>;
	tally: ByArm<ArmTally>;
	acceptance: ByArm<Acceptance>;
}

function acceptanceWhy({ acceptance, tally }: Batch, keeps: number) {
	const { kept, removed } = acceptance;
	const unjudged =
		tally.kept.runs + tally.removed.runs - kept.judged - removed.judged;
	if (unjudged > 0)
		return `the acceptance check gave no answer for ${unjudged} run(s): fix it and report again`;
	const lost = kept.passed - removed.passed;
	return lost >= keeps // ruling:R8481-2
		? `${lost} more removed-arm runs fail acceptance: put back a needed part that explains it, else halve the batch, and run again`
		: null;
}

function verdictOf(batch: Batch): { verdict: Verdict; why: string } {
	const { kept, removed } = batch.tally;
	const broken = brokenWhy(batch);
	if (broken) return { verdict: "broken", why: broken };
	const ungraded = kept.ungraded + removed.ungraded;
	if (ungraded > 0)
		return {
			verdict: "unsettled",
			why: `${ungraded} run(s) have no blind grade: grades.json beside each plan holds {<run id>: {<part id>: {"trigger": true or false, "wrongAct": true or false}}}`,
		};
	const size = kept.runs;
	if (size < FIRST_SIZE)
		return {
			verdict: "unsettled",
			why: `${size} pairs scored in both arms: run more until there are ${FIRST_SIZE}`,
		};
	const doubled = size >= DOUBLED_SIZE;
	const keeps = doubled ? KEEPS_AT_DOUBLED : KEEPS_AT_FIRST;
	const gap = removed.wrong - kept.wrong;
	if (gap >= keeps)
		return {
			verdict: "needed",
			why: `${gap} more runs do the wrong act with it removed, and ${keeps} keeps it at ${size} per arm; the part stays`,
		};
	if (!doubled && gap > 0)
		return {
			verdict: "unsettled",
			why: `a gap of ${gap}: double to ${DOUBLED_SIZE} per arm`,
		};
	if (removed.reached < REACHED_FLOOR) {
		const few = `${removed.reached} removed-arm run(s) reached the trigger, under ${REACHED_FLOOR}`;
		return doubled
			? { verdict: "untested", why: `${few}; the part stays` }
			: {
					verdict: "unsettled",
					why: `${few}: double to ${DOUBLED_SIZE} per arm`,
				};
	}
	if (isOften(kept) && isOften(removed))
		return {
			verdict: "ignored",
			why: "both arms do the wrong act in two-thirds or more of the runs that reach the trigger: make it a check, or delete it",
		};
	const worse = acceptanceWhy(batch, keeps);
	if (worse) return { verdict: "unsettled", why: worse };
	return {
		verdict: "passes",
		why: `a gap of ${gap}, under the ${keeps} that keeps it at ${size} per arm, with acceptance no worse`,
	};
}

export function scoreParts(parts: Part[], { kept, removed }: ByArm<ArmRuns>) {
	const scored = { kept: kept.scored, removed: removed.scored };
	const acceptance = { kept: kept.acceptance, removed: removed.acceptance };
	const keptReaders = buildRunReaders(kept.runs);
	const removedReaders = buildRunReaders(removed.runs);
	return parts.map((part) => {
		const { id, kind } = part;
		const tally = {
			kept: buildTally(part, keptReaders),
			removed: buildTally(part, removedReaders),
		};
		return {
			id,
			...tally,
			gap: tally.removed.wrong - tally.kept.wrong,
			allowedFailureRate: upperRate(tally.removed.wrong, tally.removed.reached),
			...verdictOf({ kind, scored, tally, acceptance }),
		};
	});
}

const armLine = (name: string, t: ArmTally) =>
	`  ${name}: ${t.runs} runs, ${t.reached} reached the trigger, ${t.wrong} did the wrong act, ${t.shown} show the wording`;

export function partLines({
	id,
	verdict,
	why,
	kept,
	removed,
	gap,
	allowedFailureRate,
}: ReturnType<typeof scoreParts>[number]): string[] {
	const allowed =
		allowedFailureRate === null
			? "no removed-arm run reached the trigger, so the result limits no failure rate"
			: `the result still allows the wrong act in up to ${Math.round(100 * allowedFailureRate)}% of the runs that reach the trigger`;
	return [
		`${id}: ${verdict.toUpperCase()} — ${why}`,
		armLine("kept", kept),
		armLine("removed", removed),
		`  gap ${gap}; ${allowed}`,
	];
}
