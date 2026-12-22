// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { sweepMarkers } from "./lib/arbiter-testkit.ts";
import {
	CLOSE_CHECK_LOG,
	CLOSE_RIVALS_PREFIX,
	limbOf,
	ROUND_CHECK_LOG,
	ROUND_CHECK_PREFIX,
	SESSION_MAX,
	SESSION_PREFIX,
	SHAPE_PREFIX,
} from "./lib/priced-options-limbs.js";
import {
	SHAPE_CAP,
	SHAPE_HELD_PASS,
	SHAPE_ONLY_PASS,
	SHAPE_TOO,
	STILL_WRONG,
	withUnloadable,
} from "./lib/priced-options-testkit.ts";
import { firstDrafts, MIN_CALLS } from "./lib/round-check.js";
import {
	append,
	buildCallAfter,
	buildCalls,
	buildLine,
	buildRound,
	buildSiblingBlock,
	config,
	counter,
	file,
	founder,
	notification,
	readLog,
	seed,
	setUpRoundCheck,
	stop,
	stopFeedback,
	UNDER,
} from "./lib/round-check-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { failOpenLog, writeTranscript } from "./lib/transcript-testkit.ts";

setUpRoundCheck();

const MISSHAPEN = "❓ **Q1** - **X**: pick one.";

describe("a misshapen round while the shape limb is silent (#1730)", () => {
	const lineFields = {
		callsBefore: 3,
		slot: 2,
		sinceRefusal: 1,
		tools: ["Bash"],
	};
	const misshapenRefused = () =>
		buildLine({ kind: "refused-misshapen", ...lineFields });
	const fixedPassed = () =>
		buildLine({ kind: "passed-after-refusal", ...lineFields, resent: true });

	it("names the shape fault in the under-researched refusal, past the spent ceiling", () => {
		seed(SESSION_PREFIX, SESSION_MAX);
		writeTranscript(file, founder(), ...buildCalls(3));
		const reason = stop(MISSHAPEN);
		expect(reason).toContain(UNDER);
		expect(reason).toContain("Q1: 3 tool calls");
		expect(reason).toContain(SHAPE_TOO);
		expect(reason).toContain(SHAPE_HELD_PASS);
	});

	it("refuses the unchanged re-send after one tool call on its shape, then logs the fixed re-send passed after refusal", () => {
		seed(SESSION_PREFIX, SESSION_MAX);
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(MISSHAPEN)).toContain(UNDER);
		append(buildCallAfter());
		const reason = stop(MISSHAPEN);
		expect(reason).toContain(STILL_WRONG);
		expect(reason).toContain(SHAPE_ONLY_PASS);
		expect(reason).not.toContain(UNDER);
		expect(reason).not.toContain(readRuleText("house-decision"));
		expect(counter(ROUND_CHECK_PREFIX)).toBe(2);
		expect(readLog().at(-1)).toEqual(misshapenRefused());
		expect(stop(buildRound())).toBe("");
		expect(readLog().at(-1)).toEqual(fixedPassed());
	});

	it("refuses a misshapen re-send re-priced close on its shape, after a tool call, where the close-rivals limb's cap is spent, then logs the fixed re-send passed after refusal (#2316)", () => {
		seed(SESSION_PREFIX, SESSION_MAX);
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(MISSHAPEN)).toContain(UNDER);
		seed(CLOSE_RIVALS_PREFIX, limbOf(CLOSE_RIVALS_PREFIX).cap);
		append(buildCallAfter());
		const reason = stop(buildRound(1, { close: true, relation: false }));
		expect(reason).toContain(STILL_WRONG);
		expect(reason).not.toContain(UNDER);
		expect(readLog().at(-1)).toEqual(misshapenRefused());
		expect(stop(buildRound(1, { close: true }))).toBe("");
		expect(readLog().at(-1)).toEqual(fixedPassed());
	});

	it("lists still-misshapen re-sends in record order, not message order, the close-judged one included (#2576)", () => {
		seed(SESSION_PREFIX, SESSION_MAX);
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(`${MISSHAPEN}\n\n❓ **Q2** - **Y**: pick one.`)).toContain(
			UNDER,
		);
		seed(CLOSE_RIVALS_PREFIX, limbOf(CLOSE_RIVALS_PREFIX).cap);
		append(buildCallAfter());
		const reason = stop(
			`${buildRound(2, { close: true, relation: false })}\n\n${MISSHAPEN}`,
		);
		const q1 = reason.indexOf(STILL_WRONG);
		const q2 = reason.indexOf(STILL_WRONG.replace("Q1", "Q2"));
		expect(q1).toBeGreaterThan(-1);
		expect(q1).toBeLessThan(q2);
		expect(readLog().slice(-2)).toEqual([
			misshapenRefused(),
			{ ...misshapenRefused(), round: "2" },
		]);
	});

	it("holds the shape where the shape limb's own cap is spent and the ceiling is not", () => {
		seed(SHAPE_PREFIX, SHAPE_CAP);
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(MISSHAPEN)).toContain(SHAPE_TOO);
		append(buildCallAfter());
		expect(stop(MISSHAPEN)).toContain(STILL_WRONG);
	});

	it("holds the shape where the ceiling's last block is reserved from shape", () => {
		seed(SESSION_PREFIX, SESSION_MAX - 1);
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(MISSHAPEN)).toContain(SHAPE_TOO);
		expect(counter(SESSION_PREFIX)).toBe(SESSION_MAX - 1);
	});

	it("leaves the shape to the shape limb where that limb speaks", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		const first = stop(MISSHAPEN);
		expect(first).toContain(UNDER);
		expect(first).not.toContain(SHAPE_TOO);
		expect(counter(SHAPE_PREFIX)).toBe(1);
		append(buildCallAfter());
		expect(stop(MISSHAPEN)).not.toBe("");
		expect(counter(SHAPE_PREFIX)).toBe(2);
		expect(counter(ROUND_CHECK_PREFIX)).toBe(1);
	});
});

describe("the round-check log", () => {
	it("logs a refusal, a re-refusal and the pass after them", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		stop(buildRound());
		stop(buildRound());
		append(buildCallAfter("Read"));
		stop(buildRound());
		expect(readLog()).toEqual([
			buildLine({ kind: "refused", callsBefore: 3, slot: 1 }),
			buildLine({
				kind: "refused",
				callsBefore: 3,
				slot: 2,
				sinceRefusal: 0,
				tools: [],
			}),
			buildLine({
				kind: "passed-after-refusal",
				callsBefore: 3,
				slot: 2,
				sinceRefusal: 1,
				tools: ["Read"],
				resent: true,
			}),
		]);
	});

	it("logs a refused question the passing send left out", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		stop(buildRound());
		append(buildCallAfter());
		expect(stop("Settled it from the config; acting on (A).")).toBe("");
		expect(readLog().at(-1)).toEqual(
			buildLine({
				kind: "passed-after-refusal",
				callsBefore: 3,
				slot: 1,
				sinceRefusal: 1,
				tools: ["Bash"],
				resent: false,
			}),
		);
	});

	it("logs a round passed unrefused, and nothing while another limb blocks", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS));
		expect(stop(`${buildRound()}\n\n❓ **Q2** - **X**: pick one.`)).not.toBe(
			"",
		);
		expect(readLog()).toEqual([]);
		expect(stop(buildRound())).toBe("");
		expect(readLog()).toEqual([
			buildLine({
				round: "2",
				kind: "passed-unrefused",
				callsBefore: MIN_CALLS,
				slot: 0,
				resent: false,
				firstSent: expect.any(String),
			}),
			buildLine({
				kind: "passed-unrefused",
				callsBefore: MIN_CALLS,
				slot: 0,
				firstSent: expect.any(String),
			}),
		]);
	});

	it("logs a question another limb blocked first at its first send's count (#1751)", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS));
		expect(stop(`${buildRound()}\n\n❓ **Q2** - **X**: pick one.`)).not.toBe(
			"",
		);
		append(...buildCalls(3));
		expect(stop(buildRound())).toBe("");
		expect(readLog()).toContainEqual(
			buildLine({
				kind: "passed-unrefused",
				callsBefore: MIN_CALLS,
				slot: 0,
				firstSent: expect.any(String),
			}),
		);
	});

	it("counts a held question left out and a fresh one from one Stop as two first drafts (#1949)", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS));
		expect(stop(`${buildRound()}\n\n❓ **Q2** - **X**: pick one.`)).not.toBe(
			"",
		);
		append(...buildCalls(3));
		expect(stop(buildRound(3))).toBe("");
		expect(new Set(readLog().map((l: { at: string }) => l.at)).size).toBe(1);
		expect([...firstDrafts(readLog()).values()]).toEqual([
			MIN_CALLS,
			MIN_CALLS + 3,
		]);
	});

	it("logs a held question, never refused, that the passing send left out (#1799)", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS));
		expect(stop(`${buildRound()}\n\n❓ **Q2** - **X**: pick one.`)).not.toBe(
			"",
		);
		expect(stop("Settled it from the config; acting on (A).")).toBe("");
		expect(readLog()).toEqual([
			buildLine({
				kind: "passed-unrefused",
				callsBefore: MIN_CALLS,
				slot: 0,
				resent: false,
				firstSent: expect.any(String),
			}),
			buildLine({
				round: "2",
				kind: "passed-unrefused",
				callsBefore: MIN_CALLS,
				slot: 0,
				resent: false,
				firstSent: expect.any(String),
			}),
		]);
	});

	it("passes and logs a null count where the transcript cannot say", () => {
		expect(stop(buildRound())).toBe("");
		expect(readLog()).toEqual([
			buildLine({ kind: "passed-unrefused", callsBefore: null, slot: 0 }),
		]);
		expect(failOpenLog(config)).toContain("guard-priced-options round-check");
	});

	it("still passes a question, logging one fail-open line, when the log writer's library will not load (#1747)", () => {
		withUnloadable("refusal-log", () => {
			writeTranscript(file, founder(), ...buildCalls(MIN_CALLS));
			expect(stop(buildRound())).toBe("");
		});
		expect(
			failOpenLog(config).match(
				/log \.round-check-log\.jsonl would not be written/g,
			),
		).toHaveLength(1);
	});

	it("is named outside every swept marker family, apart from the close-check log", () => {
		expect(sweepMarkers([ROUND_CHECK_LOG])).toEqual([]);
		expect(ROUND_CHECK_LOG).not.toBe(CLOSE_CHECK_LOG);
	});
});

describe("a pass another Stop hook refuses (#1799)", () => {
	it("counts the re-send once, at its first draft's count", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS + 1));
		expect(stop(buildRound())).toBe("");
		append(buildSiblingBlock());
		append(...buildCalls(3));
		expect(stop(buildRound())).toBe("");
		expect(readLog()).toEqual([
			buildLine({
				kind: "passed-unrefused",
				callsBefore: MIN_CALLS + 1,
				slot: 0,
			}),
		]);
		expect([...firstDrafts(readLog()).values()]).toEqual([MIN_CALLS + 1]);
	});

	it("does not refuse again a question that passed after its refusal", () => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
		append(buildCallAfter());
		expect(stop(buildRound())).toBe("");
		append(buildSiblingBlock());
		expect(stop(buildRound())).toBe("");
		expect(readLog().map((l: { kind: string }) => l.kind)).toEqual([
			"refused",
			"passed-after-refusal",
		]);
		expect(counter(ROUND_CHECK_PREFIX)).toBe(1);
	});

	it("still judges a new question the re-send adds", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS + 1));
		expect(stop(buildRound())).toBe("");
		append(buildSiblingBlock());
		expect(stop(`${buildRound()}\n\n${buildRound(2)}`)).toBe("");
		expect(readLog().map((l: { round: string }) => l.round)).toEqual([
			"1",
			"2",
		]);
	});

	it("keeps the pass through this guard's own block on the re-send", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS + 1));
		expect(stop(buildRound())).toBe("");
		append(buildSiblingBlock());
		expect(stop(`${buildRound()}\n\n❓ **Q2** - **X**: pick one.`)).not.toBe(
			"",
		);
		append(stopFeedback());
		expect(stop(`${buildRound()}\n\n${buildRound(2)}`)).toBe("");
		expect(readLog().map((l: { round: string }) => l.round)).toEqual([
			"1",
			"2",
		]);
	});

	it("retires the pass where the transcript cannot say at the re-send", () => {
		writeTranscript(file, founder(), ...buildCalls(MIN_CALLS + 1));
		expect(stop(buildRound())).toBe("");
		append(buildSiblingBlock());
		fs.rmSync(file);
		expect(stop(buildRound())).toBe("");
		expect(readLog()).toEqual([
			buildLine({
				kind: "passed-unrefused",
				callsBefore: MIN_CALLS + 1,
				slot: 0,
			}),
			buildLine({ kind: "passed-unrefused", callsBefore: null, slot: 0 }),
		]);
	});

	it.each([
		["the founder speaks", () => founder()],
		["a task notification wakes the session", () => notification()],
	])("judges a reused number afresh once %s", (_name, next) => {
		writeTranscript(file, founder(), ...buildCalls(3));
		expect(stop(buildRound())).toContain(UNDER);
		append(buildCallAfter());
		expect(stop(buildRound())).toBe("");
		append(buildSiblingBlock());
		append(next());
		expect(stop(buildRound())).toContain(UNDER);
	});
});
