// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { coreFile, seenFrom } from "./lib/core-path-testkit.ts";
import { readJsonl } from "./lib/jsonl.js";
import { API_PROMPT } from "./lib/loop-prompts.js";
import { markersDir } from "./lib/marker-root.js";
import {
	CLOSE_CHECK_LOG,
	CLOSE_RIVALS_PREFIX,
	CLOSE_RIVALS_RECORD_PREFIX,
	limbOf,
	RESEARCH_LADDER_PREFIX,
	ROUND_CHECK_PREFIX,
	ROUND_CHECK_RECORD_PREFIX,
	SESSION_MAX,
	SESSION_PREFIX,
} from "./lib/priced-options-limbs.js";
import {
	EXEMPT_NAMES,
	LADDER,
	SHAPE_TOO,
} from "./lib/priced-options-testkit.ts";
import { logPath } from "./lib/refusal-log.js";
import { MIN_CALLS } from "./lib/round-check.js";
import {
	append,
	buildCallAfter,
	buildCalls,
	buildLine,
	buildRound,
	config,
	counter,
	dir,
	file,
	founder,
	GUARD,
	readLog,
	seed,
	setUpRoundCheck,
	sid,
	stop,
	UNDER,
} from "./lib/round-check-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";
import {
	failOpenLog,
	LATER,
	writeTranscript,
} from "./lib/transcript-testkit.ts";

setUpRoundCheck();

const founderAfter = () =>
	JSON.stringify({
		type: "user",
		origin: { kind: "human" },
		timestamp: new Date(Date.now() + LATER).toISOString(),
		message: { role: "user", content: "go on" },
	});

const RESENT = "re-sent with no tool call since this check refused it";

const CLOSE = "so the recommendation could flip";

describe("the threshold", () => {
	it("refuses a not-close round under the threshold with the rule:house-decision text", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS - 1));
		const reason = stop(buildRound());
		expect(reason).toContain(UNDER);
		expect(reason).toContain(
			`Q1: ${MIN_CALLS - 1} tool calls since the founder last spoke, under the ${MIN_CALLS}`,
		);
		expect(reason).toContain(
			seenFrom(dir, () => readRuleText("house-decision")),
		);
	});

	it("points at the rule file where the store will not read (#3189)", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS - 1));
		const empty = fs.mkdtempSync(path.join(dir, "rules-"));
		const reason = readStopGuardReason(GUARD, {
			dir,
			sid,
			message: buildRound(),
			transcript: file,
			env: { WFC_RULES_DIR: empty },
		});
		expect(reason).toContain(UNDER);
		expect(reason).toContain(
			`the rule could not be read from ${coreFile("docs/agents/rules/house-decision.txt")}`,
		);
		expect(failOpenLog(path.join(dir, "config"))).toContain(
			"guard-priced-options house-decision rule-text house-decision",
		);
	});

	it("passes one at the threshold", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS));
		expect(stop(buildRound())).toBe("");
	});

	it("counts only since the founder's last message", () => {
		writeTranscript(
			file,
			founder(),
			...buildCalls(12),
			founder(),
			...buildCalls(2),
		);
		expect(stop(buildRound())).toContain("Q1: 2 tool calls");
	});

	// #3378
	it("counts past a refill loop's resume prompt", () => {
		writeTranscript(
			file,
			founder(),
			...buildCalls(MIN_CALLS - 2),
			founder(API_PROMPT),
			...buildCalls(2),
		);
		expect(stop(buildRound())).toBe("");
	});

	it("leaves a message with no round alone", () => {
		writeTranscript(file, founder());
		expect(stop("Done.")).toBe("");
	});
});

describe("clearing", () => {
	beforeEach(() => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
	});

	it("passes the re-send once a tool call has run since the refusal", () => {
		append(buildCallAfter());
		expect(stop(buildRound())).toBe("");
	});

	it("refuses a re-send with no tool call since, again", () => {
		expect(stop(buildRound())).toContain(RESENT);
		append(buildCallAfter());
		expect(stop(buildRound())).toBe("");
	});

	it("judges a new question afresh, on the founder's count", () => {
		append(buildCallAfter());
		expect(stop(`${buildRound()}\n\n${buildRound(2)}`)).toContain(
			"Q2: 4 tool calls",
		);
	});

	it("drops the record once the founder speaks after it", () => {
		append(founderAfter(), ...buildCalls(MIN_CALLS));
		expect(stop(buildRound())).toBe("");
	});
});

describe("beside the close-rivals limb", () => {
	it("leaves a round both catch to the close-rivals limb's one refusal", () => {
		writeTranscript(file, founder(), ...buildCalls(2));
		const reason = stop(buildRound(1, { close: true }));
		expect(reason).toContain(CLOSE);
		expect(reason).not.toContain(UNDER);
		const resent = stop(buildRound(1, { close: true }));
		expect(resent).toContain(LADDER);
		expect(resent).not.toContain(UNDER);
		expect(counter(ROUND_CHECK_PREFIX)).toBe(0);
		expect(readLog()).toEqual([]);
	});

	it("leaves a low-top round under the threshold to the close-rivals limb and its ladder (#2327, #2328)", () => {
		writeTranscript(file, founder(), ...buildCalls(2));
		const lowTop =
			"❓ **Q1** — Which?\n\nRelation: independent, so any combination is takeable\n\n" +
			"(A) option A\nConfidence: 60% (50% - 70%). why\n\n" +
			"(B) option B\nConfidence: 30% (20% - 40%). why\n\n➡ (A).";
		const reason = stop(lowTop);
		expect(reason).toContain("so none is likely right");
		expect(reason).not.toContain(UNDER);
		const resent = stop(lowTop);
		expect(resent).toContain(LADDER);
		expect(resent).not.toContain(UNDER);
		expect(counter(ROUND_CHECK_PREFIX)).toBe(0);
		expect(readLog()).toEqual([]);
		expect(readJsonl(logPath(dir, CLOSE_CHECK_LOG))?.rows).toEqual([
			expect.objectContaining({ kind: "refused", trigger: "low-top" }),
			expect.objectContaining({ kind: "refused-ladder" }),
		]);
	});

	it("leaves a close-refused question re-priced apart to the close-rivals limb", () => {
		writeTranscript(file, founder(), ...buildCalls(2));
		expect(stop(buildRound(1, { close: true }))).toContain(CLOSE);
		append(buildCallAfter());
		expect(stop(buildRound())).toBe("");
	});

	it("pairs its refusal with the pass of a re-send the close-rivals limb took (#2076)", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
		append(buildCallAfter("Read"));
		expect(stop(buildRound(1, { close: true }))).toContain(CLOSE);
		expect(stop(buildRound())).toBe("");
		expect(readLog()).toEqual([
			buildLine({ kind: "refused", callsBefore: 3, slot: 1 }),
			buildLine({
				kind: "passed-after-refusal",
				callsBefore: 3,
				slot: 1,
				sinceRefusal: 1,
				tools: ["Read"],
				resent: true,
			}),
		]);
	});

	const resentLog = () => [
		buildLine({ kind: "refused", callsBefore: 3, slot: 1 }),
		buildLine({
			kind: "refused",
			callsBefore: 3,
			slot: 2,
			sinceRefusal: 0,
			tools: [],
		}),
	];
	const passedLog = () =>
		buildLine({
			kind: "passed-after-refusal",
			callsBefore: 3,
			slot: 2,
			sinceRefusal: 1,
			tools: ["Read"],
			resent: true,
		});

	it("refuses a bare re-send re-priced close that the close-rivals limb, at its cap, passes (#2244)", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
		seed(CLOSE_RIVALS_PREFIX, limbOf(CLOSE_RIVALS_PREFIX).cap);
		expect(stop(buildRound(1, { close: true }))).toContain(RESENT);
		expect(readLog()).toEqual(resentLog());
		append(buildCallAfter("Read"));
		expect(stop(buildRound(1, { close: true }))).toBe("");
		expect(readLog()).toEqual([...resentLog(), passedLog()]);
	});

	it("refuses a bare re-send re-priced close that the close-rivals limb passes on an unreadable record (#2244)", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
		fs.mkdirSync(
			path.join(markersDir(dir), `${CLOSE_RIVALS_RECORD_PREFIX}${sid}`),
			{ recursive: true },
		);
		expect(stop(buildRound(1, { close: true }))).toContain(RESENT);
		expect(readLog()).toEqual(resentLog());
		append(buildCallAfter("Read"));
		expect(stop(buildRound(1, { close: true }))).toBe("");
		expect(readLog()).toEqual([...resentLog(), passedLog()]);
	});

	it("leaves a bare still-close re-send to the research ladder, and refuses it once the ladder's cap is spent (#2244)", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
		expect(stop(buildRound(1, { close: true }))).toContain(CLOSE);
		const laddered = stop(buildRound(1, { close: true }));
		expect(laddered).toContain(LADDER);
		expect(laddered).not.toContain(RESENT);
		seed(RESEARCH_LADDER_PREFIX, limbOf(RESEARCH_LADDER_PREFIX).cap);
		expect(stop(buildRound(1, { close: true }))).toContain(RESENT);
		expect(readLog()).toEqual(resentLog());
		append(buildCallAfter("Read"));
		expect(stop(buildRound(1, { close: true }))).toBe("");
		expect(readLog()).toEqual([...resentLog(), passedLog()]);
	});

	it("passes a bare re-send re-priced close at its own cap, logged as after its refusal (#2316)", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
		seed(CLOSE_RIVALS_PREFIX, limbOf(CLOSE_RIVALS_PREFIX).cap);
		seed(ROUND_CHECK_PREFIX, limbOf(ROUND_CHECK_PREFIX).cap);
		expect(stop(buildRound(1, { close: true }))).toBe("");
		expect(readLog().at(-1)).toEqual(
			buildLine({
				kind: "passed-after-refusal",
				callsBefore: 3,
				slot: limbOf(ROUND_CHECK_PREFIX).cap,
				sinceRefusal: 0,
				tools: [],
				resent: true,
			}),
		);
	});

	it("refuses its own question in the same block as a close one", () => {
		writeTranscript(file, founder(), ...buildCalls(2));
		const reason = stop(
			`${buildRound(1, { close: true })}\n\n${buildRound(2)}`,
		);
		expect(reason).toContain(CLOSE);
		expect(reason).toContain("Q2: 2 tool calls");
	});
});

describe("cap and ceiling", () => {
	it("lets the fourth refusal through at its cap of 3", () => {
		writeTranscript(file, founder());
		for (const n of [1, 2, 3]) expect(stop(buildRound(n))).toContain(UNDER);
		expect(counter(ROUND_CHECK_PREFIX)).toBe(3);
		expect(stop(buildRound(4))).toBe("");
		expect(readLog().find((l: { round: string }) => l.round === "4")).toEqual(
			buildLine({ round: "4", kind: "passed-at-cap", callsBefore: 0, slot: 3 }),
		);
	});

	it("promises no refusal of the re-send on the refusal that spends its cap (#1808)", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		for (let i = 0; i < 2; i++)
			expect(stop(buildRound())).toContain(
				"a re-send with none is refused again",
			);
		const last = stop(buildRound());
		expect(last).toContain(UNDER);
		expect(last).not.toContain("refused again");
		expect(last).toContain(
			"This is this check's last refusal this session, so it will not refuse the re-send: research it before sending it.",
		);
	});

	it("lets a bare re-send through at the cap, logged as after its refusal", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		for (let i = 0; i < 3; i++) expect(stop(buildRound())).toContain(UNDER);
		expect(stop(buildRound())).toBe("");
		expect(readLog().at(-1)).toEqual(
			buildLine({
				kind: "passed-after-refusal",
				callsBefore: 3,
				slot: 3,
				sinceRefusal: 0,
				tools: [],
				resent: true,
			}),
		);
	});

	it("logs a question held past the spent cap at its first send's count (#1751)", () => {
		writeTranscript(file, founder());
		for (const n of [1, 2, 3]) expect(stop(buildRound(n))).toContain(UNDER);
		expect(stop(`${buildRound(4)}\n\n❓ **Q5** - **X**: pick one.`)).not.toBe(
			"",
		);
		append(...buildCalls(12));
		expect(stop(buildRound(4))).toBe("");
		expect(readLog().find((l: { round: string }) => l.round === "4")).toEqual(
			buildLine({
				round: "4",
				kind: "passed-at-cap",
				callsBefore: 0,
				slot: 3,
				firstSent: expect.any(String),
			}),
		);
	});

	it.each([
		["will not parse", "{"],
		[
			"holds a question refused at no time",
			JSON.stringify({
				at: Date.now(),
				questions: [{ number: "1", callsBefore: 3, refusedAt: "then" }],
			}),
		],
	])("stands aside for a turn whose refusal record %s", (_name, text) => {
		fs.mkdirSync(markersDir(dir), { recursive: true });
		fs.writeFileSync(
			path.join(markersDir(dir), `${ROUND_CHECK_RECORD_PREFIX}${sid}`),
			text,
		);
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toBe("");
		expect(readLog()).toEqual([]);
		expect(failOpenLog(config)).toContain("limb skipped");
	});

	it("still refuses once the session ceiling is spent", () => {
		seed(SESSION_PREFIX, SESSION_MAX);
		writeTranscript(file, founder());
		const reason = stop(buildRound());
		expect(reason).toContain(UNDER);
		expect(reason).not.toContain(SHAPE_TOO);
		expect(reason).toContain("checks may still block this session");
		for (const name of EXEMPT_NAMES) expect(reason).toContain(name);
		expect(counter(SESSION_PREFIX)).toBe(SESSION_MAX);
	});
});
