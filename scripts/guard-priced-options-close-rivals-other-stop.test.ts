// @vitest-environment node

import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
	append,
	BOTH,
	buildSiblingBlock,
	CLOSE,
	counter,
	dir,
	file,
	founder,
	GAP_ONLY,
	NEITHER,
	notification,
	RESEARCH,
	readKinds,
	round,
	seed,
	stop,
	stopFeedback,
	UNMEASURED,
	write,
} from "./lib/close-rivals-testkit.ts";
import { readJsonl } from "./lib/jsonl.js";
import { ROUND_CHECK_LOG } from "./lib/priced-options-limbs.js";
import { logPath } from "./lib/refusal-log.js";
import { writeTranscript } from "./lib/transcript-testkit.ts";

describe("a pass another Stop hook refuses (#1844)", () => {
	beforeEach(() => write(founder()));

	const passOnResend = () => {
		expect(stop(round(BOTH))).toContain(CLOSE);
		expect(stop(round(BOTH, { extra: UNMEASURED }))).toBe("");
	};

	it("does not refuse the re-send again, nor log it twice", () => {
		passOnResend();
		append(buildSiblingBlock());
		expect(stop(round(BOTH, { extra: UNMEASURED }))).toBe("");
		expect(readKinds()).toEqual(["refused", "passed-after-refusal"]);
		expect(counter(".close-rivals-nagged-")).toBe(1);
	});

	it("does not log twice a close question it passed at its cap", () => {
		seed(".close-rivals-nagged-", 3);
		expect(stop(round(BOTH))).toBe("");
		append(buildSiblingBlock());
		expect(stop(round(BOTH))).toBe("");
		expect(readKinds()).toEqual(["passed-at-cap"]);
	});

	it("leaves the re-send to this limb, so the under-researched-round limb does not judge it", () => {
		writeTranscript(file, founder());
		passOnResend();
		append(buildSiblingBlock());
		expect(stop(round(NEITHER))).toBe("");
	});

	it("keeps the pass through this guard's own block on the re-send", () => {
		passOnResend();
		append(buildSiblingBlock());
		expect(stop(`${round(BOTH)}\n\n${round(GAP_ONLY, { n: 2 })}`)).toContain(
			"Q2:",
		);
		append(stopFeedback());
		expect(stop(`${round(BOTH)}\n\n${round(GAP_ONLY, { n: 2 })}`)).toBe("");
		expect(readKinds()).toEqual([
			"refused",
			"passed-after-refusal",
			"refused",
			"passed-after-refusal",
		]);
	});

	it("leaves to the under-researched-round limb a question it passed, re-sent close (#1949)", () => {
		expect(stop(round(NEITHER))).toBe("");
		const countRoundLines = () =>
			readJsonl(logPath(dir, ROUND_CHECK_LOG))?.rows.length;
		const logged = countRoundLines();
		append(buildSiblingBlock());
		expect(stop(round(BOTH))).toBe("");
		expect(readKinds()).toEqual([]);
		expect(countRoundLines()).toBe(logged);
	});

	it("judges afresh a reused number the under-researched-round limb passed, once the founder speaks", () => {
		expect(stop(round(NEITHER))).toBe("");
		append(buildSiblingBlock());
		append(founder(), ...RESEARCH);
		expect(stop(round(BOTH))).toContain(CLOSE);
	});

	it("retires the pass where the transcript cannot say at the re-send", () => {
		passOnResend();
		append(buildSiblingBlock());
		fs.rmSync(file);
		expect(stop(round(BOTH))).toContain(CLOSE);
	});

	it.each([
		["the founder speaks", () => founder()],
		["a task notification wakes the session", () => notification()],
	])("judges a reused number afresh once %s", (_name, next) => {
		passOnResend();
		append(buildSiblingBlock());
		append(next(), ...RESEARCH);
		expect(stop(round(BOTH))).toContain(CLOSE);
	});
});
