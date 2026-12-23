// @vitest-environment node

import { describe, expect, it } from "vitest";
import { type JudgeFakePlan, judgeServe } from "./gate-judge-fake.ts";
import { askMeaning } from "./message-meaning.mts";
import { buildFound, buildMeaningPlan } from "./message-meaning-testkit.ts";

const ask = (
	message: string,
	plan: Exclude<JudgeFakePlan, { hang: true }> = buildMeaningPlan(),
) => {
	const prompts: string[] = [];
	const read = askMeaning(message, { judge: judgeServe(plan, prompts) });
	return { read, prompts };
};

describe("which messages are read", () => {
	it.each([
		[
			"a question round",
			"❓ **Q1** Which?\n\nresult: x — nothing waits on you",
		],
		["no status marker", "Reply with the Stripe API key."],
		["a needs input:", "Which one?\n\nneeds input: the pick"],
		["an item left with him", "Done.\n\nresult: landed — waits on you: #907"],
		[
			"an item left on another repo's ticket",
			"Done.\n\nresult: landed — waits on you: owner/repo#12",
		],
	])("reads a message with %s", (_l, message) => {
		expect(ask(message).prompts).toHaveLength(1);
	});

	it.each([
		["nothing left with him", "Done.\n\nresult: landed — nothing waits on you"],
		["a bare result:", "Done.\n\nresult: landed"],
		["a waiting:", "Dispatched.\n\nwaiting: the review"],
	])("skips a message with %s", (_l, message) => {
		expect(ask(message)).toEqual({ read: null, prompts: [] });
	});
});

describe("askMeaning", () => {
	const Message = "Drop the key here.";

	it("puts the whole message to the model, and nothing found reads empty", () => {
		const { read, prompts } = ask(Message);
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
		const { read } = ask(
			Message,
			buildMeaningPlan({
				secret: buildFound("Drop the key"),
				approval: [{ question: "Q2", quote: "Happy with it?" }],
				whoActs: [{ question: "3", quote: "You run it" }],
			}),
		);
		expect(read).toMatchObject({
			reading: {
				secret: "Drop the key",
				approval: new Map([["2", "Happy with it?"]]),
				whoActs: new Map([["3", "You run it"]]),
			},
		});
	});

	it("keeps a yes the model quoted no words for", () => {
		const { read } = ask(
			Message,
			buildMeaningPlan({ stepsElsewhere: buildFound(" ") }),
		);
		expect(read).toMatchObject({
			reading: { stepsElsewhere: "(no words quoted)" },
		});
	});

	it.each([
		["a missing field", { secret: undefined }],
		["a finding with no yes", { stepsElsewhere: { quote: "" } }],
		["questions that are no list", { approval: "Q1" }],
	])("does not read a reply with %s", (_l, found) => {
		expect(ask(Message, buildMeaningPlan(found)).read).toEqual({
			why: "the judge's reply did not fit its schema",
		});
	});

	it("says why where the judge fails", () => {
		expect(ask(Message, { exit: 1 }).read).toEqual({
			why: "the judge exited 1",
		});
	});
});
