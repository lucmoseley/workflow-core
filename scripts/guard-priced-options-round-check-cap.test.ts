// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { markersDir } from "./lib/marker-root.js";
import {
	ROUND_CHECK_PREFIX,
	ROUND_CHECK_RECORD_PREFIX,
	SESSION_MAX,
	SESSION_PREFIX,
} from "./lib/priced-options-limbs.js";
import { EXEMPT_NAMES, SHAPE_TOO } from "./lib/priced-options-testkit.ts";
import {
	append,
	buildCalls,
	buildLine,
	buildRound,
	config,
	counter,
	dir,
	file,
	founder,
	readLog,
	seed,
	setUpRoundCheck,
	sid,
	stop,
	UNDER,
} from "./lib/round-check-testkit.ts";
import { failOpenLog, writeTranscript } from "./lib/transcript-testkit.ts";

setUpRoundCheck();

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
