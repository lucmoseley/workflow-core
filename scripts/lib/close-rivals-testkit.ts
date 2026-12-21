import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { readJsonl } from "./jsonl.js";
import { entryAt } from "./list-entry.mts";
import { markersDir } from "./marker-root.js";
import {
	CLOSE_CHECK_LOG,
	limbOf,
	RESEARCH_LADDER_PREFIX,
} from "./priced-options-limbs.js";
import { sessionCounters } from "./priced-options-testkit.ts";
import { logPath } from "./refusal-log.js";
import { readStopGuardReason } from "./stop-guard-testkit.ts";
import {
	buildBashCall,
	researchCalls,
	transcriptRecords,
	writeTranscript,
} from "./transcript-testkit.ts";

const GUARD = path.join(__dirname, "..", "guard-priced-options.js");
export const closeLog = (root: string): string =>
	logPath(root, CLOSE_CHECK_LOG);

const records = transcriptRecords("2026-09-27T10:00:00Z");
const { reset } = records;
export const {
	stampAfter,
	founder,
	toolResult,
	notification,
	stopFeedback,
	buildSiblingBlock,
	buildSkillBody,
} = records;

export let dir: string;
export let file: string;
export let config: string;
export let sid: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "close-rivals-"));
	file = path.join(dir, "transcript.jsonl");
	config = path.join(dir, "config");
	sid = `close-rivals-${Math.random().toString(36).slice(2)}`;
	reset();
	seed(RESEARCH_LADDER_PREFIX, limbOf(RESEARCH_LADDER_PREFIX).cap);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export const stop = (
	message: string,
	{
		job = false,
		transcript = file,
	}: { job?: boolean; transcript?: string } = {},
) => readStopGuardReason(GUARD, { dir, sid, message, job, transcript });

export const RESEARCH = researchCalls().map((call) => JSON.stringify(call));
export const write = (...lines: string[]) =>
	writeTranscript(file, ...lines, ...RESEARCH);

export type Opt = [string, string];
export function round(
	opts: Opt[],
	{
		relation = "rivals for one slot",
		extra = "",
		n = 1,
	}: { relation?: string; extra?: string; n?: number } = {},
): string {
	const body = opts
		.map(([l, price]) => `(${l}) option ${l}\nConfidence: ${price}. why`)
		.join("\n\n");
	return (
		`❓ **Q${n}** — Which?\n\nRelation: ${relation}\n\n${body}\n\n` +
		`➡ (${entryAt(opts, 0, "the round's first option")[0]}).${extra ? `\n\n${extra}` : ""}`
	);
}
export const withMarker = (m: string) =>
	`${m}\n\nneeds input: which option for Q1`;

export const BOTH: Opt[] = [
	["A", "55% (45% - 65%)"],
	["B", "45% (35% - 55%)"],
];
export const OVERLAP_ONLY: Opt[] = [
	["A", "70% (50% - 90%)"],
	["B", "30% (20% - 55%)"],
];
export const GAP_ONLY: Opt[] = [
	["A", "62% (58% - 66%)"],
	["B", "38% (34% - 42%)"],
];
export const NEITHER: Opt[] = [
	["A", "80% (75% - 85%)"],
	["B", "20% (15% - 25%)"],
];

export const toolCallAt = (ms: number) =>
	JSON.stringify(
		buildBashCall("ls", "t2", { timestamp: new Date(ms).toISOString() }),
	);

export const append = (...lines: string[]) =>
	fs.appendFileSync(file, `${lines.join("\n")}\n`);
export const recordFile = () =>
	path.join(markersDir(dir), `.close-rivals-record-${sid}`);
export const UNMEASURED =
	"Unmeasured: which the founder prefers, because it is taste";
export const REPRICED = "with no tool call since this check refused it";
export const CLOSE = "so the recommendation could flip";
export const TITLED =
	"❓ **Q1** — Which?\n\nRelation: rivals\n\n" +
	"(A) **Title** x\nConfidence: 80% (75% - 85%). why\n\n" +
	"(B) y\nConfidence: 20% (15% - 25%). why";
export const { counter, seed } = sessionCounters(() => ({ dir, sid }));

export const COMBINABLE = "independent, so any combination is takeable";

export const readLogLines = (): Record<string, unknown>[] =>
	readJsonl(closeLog(dir))?.rows ?? [];
export const readKinds = () => readLogLines().map((line) => line.kind);
export const expectOnlyThePass = () =>
	expect(JSON.parse(fs.readFileSync(recordFile(), "utf8")).questions).toEqual([
		{ number: "1", passedAt: expect.any(Number) },
	]);
