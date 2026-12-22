// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readJsonl } from "./lib/jsonl.js";
import { markersDir } from "./lib/marker-root.js";
import {
	CLOSE_CHECK_LOG,
	CLOSE_RIVALS_PREFIX,
	CLOSE_RIVALS_RECORD_PREFIX,
	limbOf,
	RESEARCH_LADDER_PREFIX,
	ROUND_CHECK_PREFIX,
} from "./lib/priced-options-limbs.js";
import { LADDER } from "./lib/priced-options-testkit.ts";
import { logPath } from "./lib/refusal-log.js";
import {
	append,
	buildCallAfter,
	buildCalls,
	buildLine,
	buildRound,
	counter,
	dir,
	file,
	founder,
	RESENT,
	readLog,
	seed,
	setUpRoundCheck,
	sid,
	stop,
	UNDER,
} from "./lib/round-check-testkit.ts";
import { writeTranscript } from "./lib/transcript-testkit.ts";

setUpRoundCheck();

const CLOSE = "so the recommendation could flip";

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
