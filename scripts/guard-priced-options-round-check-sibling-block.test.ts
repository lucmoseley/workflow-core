// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";

import { ROUND_CHECK_PREFIX } from "./lib/priced-options-limbs.js";

import { firstDrafts, MIN_CALLS } from "./lib/round-check.js";
import {
	append,
	buildCallAfter,
	buildCalls,
	buildLine,
	buildRound,
	buildSiblingBlock,
	counter,
	file,
	founder,
	notification,
	readLog,
	setUpRoundCheck,
	stop,
	stopFeedback,
	UNDER,
} from "./lib/round-check-testkit.ts";

import { writeTranscript } from "./lib/transcript-testkit.ts";

setUpRoundCheck();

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
