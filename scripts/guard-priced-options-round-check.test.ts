// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { coreFile, seenFrom } from "./lib/core-path-testkit.ts";
import { API_PROMPT } from "./lib/loop-prompts.js";
import { MIN_CALLS } from "./lib/round-check.js";
import {
	append,
	buildCallAfter,
	buildCalls,
	buildRound,
	dir,
	file,
	founder,
	GUARD,
	RESENT,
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
