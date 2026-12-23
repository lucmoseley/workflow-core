// @vitest-environment node

import { describe, expect, it } from "vitest";
import { type JudgeFakePlan, judgeServe } from "./gate-judge-fake.ts";
import { askMeaning, mayAskFounder } from "./message-meaning.mts";

const NO = { yes: false, quote: "" };
const NONE = { secret: NO, approval: [], whoActs: [], stepsElsewhere: NO };

describe("mayAskFounder", () => {
	it.each([
		[
			"a question round",
			"❓ **Q1** Which?\n\nresult: x — nothing waits on you",
		],
		["no status marker", "Reply with the Stripe API key."],
		["a needs input:", "Which one?\n\nneeds input: the pick"],
		["an item left with him", "Done.\n\nresult: landed — waits on you: #907"],
	])("reads a message with %s", (_l, message) => {
		expect(mayAskFounder(message)).toBe(true);
	});

	it.each([
		["nothing left with him", "Done.\n\nresult: landed — nothing waits on you"],
		["a bare result:", "Done.\n\nresult: landed"],
		["a waiting:", "Dispatched.\n\nwaiting: the review"],
	])("skips a message with %s", (_l, message) => {
		expect(mayAskFounder(message)).toBe(false);
	});
});

describe("askMeaning", () => {
	const ask = (plan: Exclude<JudgeFakePlan, { hang: true }>) => {
		const prompts: string[] = [];
		const read = askMeaning("Drop the key here.", {
			judge: judgeServe(plan, prompts),
		});
		return { read, prompts };
	};

	it("puts the whole message to the model, and nothing found reads empty", () => {
		const { read, prompts } = ask({ reading: NONE });
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain("<message>\nDrop the key here.\n</message>");
		expect(read).toEqual({
			reading: {
				secret: "",
				approval: new Map(),
				whoActs: new Map(),
				stepsElsewhere: "",
			},
		});
	});

	it("keys each question by its number, however the model writes it", () => {
		const { read } = ask({
			reading: {
				...NONE,
				secret: { yes: true, quote: "Drop the key" },
				approval: [{ question: "Q2", quote: "Happy with it?" }],
				whoActs: [{ question: "3", quote: "You run it" }],
			},
		});
		expect(read).toMatchObject({
			reading: {
				secret: "Drop the key",
				approval: new Map([["2", "Happy with it?"]]),
				whoActs: new Map([["3", "You run it"]]),
			},
		});
	});

	it("keeps a yes the model quoted no words for", () => {
		const { read } = ask({
			reading: { ...NONE, stepsElsewhere: { yes: true, quote: " " } },
		});
		expect(read).toMatchObject({
			reading: { stepsElsewhere: "(no words quoted)" },
		});
	});

	it.each([
		["a missing field", { ...NONE, secret: undefined }],
		["a finding with no yes", { ...NONE, stepsElsewhere: { quote: "" } }],
		["questions that are no list", { ...NONE, approval: "Q1" }],
	])("does not read a reply with %s", (_l, reading) => {
		expect(ask({ reading }).read).toEqual({
			why: "the judge's reply did not fit its schema",
		});
	});

	it("says why where the judge fails", () => {
		expect(ask({ exit: 1 }).read).toEqual({ why: "the judge exited 1" });
	});
});
