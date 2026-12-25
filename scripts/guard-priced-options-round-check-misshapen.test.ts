// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
	CLOSE_RIVALS_PREFIX,
	limbOf,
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
} from "./lib/priced-options-testkit.ts";

import {
	append,
	buildCallAfter,
	buildCalls,
	buildLine,
	buildRound,
	counter,
	file,
	founder,
	readLog,
	seed,
	setUpRoundCheck,
	stop,
	UNDER,
} from "./lib/round-check-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { writeTranscript } from "./lib/transcript-testkit.ts";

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
