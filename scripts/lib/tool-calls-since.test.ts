// @vitest-environment node

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const { isFounderMessage } = req("./tool-calls-since.js");
const { API_PROMPT, IDLE_PROMPT, scriptPrompt } = req("./loop-prompts.js");

const buildUserRecord = (content: string, origin?: { kind: string }) => ({
	type: "user",
	...(origin ? { origin } : {}),
	message: { role: "user", content },
});

describe("isFounderMessage", () => {
	it.each([
		["the loop's API_PROMPT", API_PROMPT],
		["the loop's IDLE_PROMPT", IDLE_PROMPT],
		["a script's typed prompt (#4844)", scriptPrompt("carry on")],
	])("skips %s, with origin human or none", (_name, prompt) => {
		expect(isFounderMessage(buildUserRecord(prompt, { kind: "human" }))).toBe(
			false,
		);
		expect(isFounderMessage(buildUserRecord(prompt))).toBe(false);
	});

	it("counts the founder's prompt that only quotes the loop's prefix", () => {
		expect(
			isFounderMessage(
				buildUserRecord(`why did it send ${API_PROMPT}`, { kind: "human" }),
			),
		).toBe(true);
	});
});
