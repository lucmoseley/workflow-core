// @vitest-environment node

import { describe, expect, it } from "vitest";
import { sweepMarkers } from "./lib/arbiter-testkit.ts";
import {
	CLOSE_CHECK_LOG,
	ROUND_CHECK_LOG,
} from "./lib/priced-options-limbs.js";
import { withUnloadable } from "./lib/priced-options-testkit.ts";
import { firstDrafts, MIN_CALLS } from "./lib/round-check.js";
import {
	append,
	buildCallAfter,
	buildCalls,
	buildLine,
	buildRound,
	config,
	file,
	founder,
	readLog,
	setUpRoundCheck,
	stop,
} from "./lib/round-check-testkit.ts";

import { failOpenLog, writeTranscript } from "./lib/transcript-testkit.ts";

setUpRoundCheck();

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
