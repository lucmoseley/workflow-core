// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REFUSED, round, stop, stopRun } from "./lib/founder-act-testkit.ts";
import {
	installJudgeFake,
	type JudgeFakePlan,
	readJudgeCalls,
} from "./lib/gate-judge-fake.ts";
import { readJsonl } from "./lib/jsonl.js";
import { markersDir } from "./lib/marker-root.js";
import { buildFound, buildMeaningPlan } from "./lib/message-meaning-testkit.ts";
import { ACTOR_ONLY_PREFIX } from "./lib/priced-options-limbs.js";

const judgeFake = installJudgeFake();

const stopJudged = (
	message: string,
	plan: JudgeFakePlan,
	{ job = false } = {},
) => {
	const { env, log } = judgeFake.env(stopRun.dir, plan);
	return { reason: stop(message, { env, job }), calls: readJudgeCalls(log) };
};
const stopRead = (message: string, reading: object, opts = {}) =>
	stopJudged(message, buildMeaningPlan(reading), opts).reason;

const WHO_ACTS = "asks the founder who performs an act";
const SENT_AWAY = "sends the founder away for his steps";
const SECRET = "has the founder give a credential's value";
const MISREAD = "where it misread, reword";

describe("a credential asked for in any words", () => {
	const Ask = "What is your Stripe API key?";

	it("is refused, quoting the words and printing the SECRET paragraph's line", () => {
		const text = stopRead(Ask, { secret: buildFound(Ask) });
		expect(text).toMatch(/^A Stop guard refused this turn/);
		expect(text).toContain(SECRET);
		expect(text).toContain(`“${Ask}”`);
		expect(text).toContain(MISREAD);
		expect(text).toMatch(/node \S+write-secret\.js AI_GATEWAY_API_KEY$/m);
		expect(text).toContain("RE-SEND THE CORRECTED MESSAGE.");
	});

	it("prints the hand-over once beside a placeholder refusal", () => {
		const text = stopRead(round("Paste `! <cmd>`, then drop your key here."), {
			secret: buildFound("drop your key here"),
		});
		expect(text).toContain(REFUSED);
		expect(text).toContain(SECRET);
		expect(text.match(/A SECRET he must supply/g)).toHaveLength(1);
	});
});

describe("a founder sent elsewhere for his steps (#4058)", () => {
	it("is refused, quoting the words", () => {
		const text = stopRead("The how-to is on the ticket.", {
			stepsElsewhere: buildFound("The how-to is on the ticket."),
		});
		expect(text).toContain(SENT_AWAY);
		expect(text).toContain("“The how-to is on the ticket.”");
		expect(text).toContain(MISREAD);
	});
});

describe("a question of who performs an act", () => {
	const bad = round("Claude runs it.");
	const whoActs = [{ question: "1", quote: "Claude runs it." }];

	it("is refused with no Blocked: line, saying to act and report", () => {
		const text = stopRead(bad, { whoActs });
		expect(text).toContain(WHO_ACTS);
		expect(text).toContain("Q1: “Claude runs it.”");
		expect(text).toContain("act, then report what you did");
		expect(text).toContain(MISREAD);
		expect(text).toContain("A FOUNDER HAND-OVER");
		expect(text).toMatch(
			/RE-SEND ONLY THE CORRECTED QUESTION, not the whole round\.$/,
		);
	});

	it("passes where its own Blocked: line says what stops the session", () => {
		const blocked = bad.replace(
			"➡ (A).",
			"Blocked: the guard denied `git merge` in the shared tree.\n\n➡ (A).",
		);
		expect(stopRead(blocked, { whoActs })).not.toContain(WHO_ACTS);
	});

	it("names only the question that lacks the line", () => {
		const text = stopRead(`${bad}\n\n${round("I push it.", { n: 2 })}`, {
			whoActs: [{ question: "2", quote: "I push it." }],
		});
		expect(text).toContain("Q2: “I push it.”");
		expect(text).not.toContain("Q1: “");
	});

	it("prints the hand-over once beside a founder-act refusal", () => {
		const text = stopRead(round("Paste `! <cmd>`."), { whoActs });
		expect(text).toContain(REFUSED);
		expect(text).toContain(WHO_ACTS);
		expect(text.match(/A FOUNDER HAND-OVER/g)).toHaveLength(1);
	});

	it("stops at its own cap of 3", () => {
		fs.mkdirSync(markersDir(stopRun.dir), { recursive: true });
		fs.writeFileSync(
			path.join(markersDir(stopRun.dir), `${ACTOR_ONLY_PREFIX}${stopRun.sid}`),
			"3\n",
		);
		expect(stopRead(bad, { whoActs })).toBe("");
	});
});

describe("the call", () => {
	const Ask = "Reply with the Stripe API key.";
	const calls = () =>
		readJsonl(
			path.join(markersDir(stopRun.dir), ".message-meaning-calls.jsonl"),
		)?.rows ?? [];

	it("is one per message, logged with its time and what it found", () => {
		const run = stopJudged(Ask, buildMeaningPlan({ secret: buildFound(Ask) }));
		expect(run.calls).toHaveLength(1);
		expect(run.calls[0]?.stdin).toContain(Ask);
		expect(calls()).toMatchObject([
			{ session: stopRun.sid, fallback: null, found: { secret: Ask } },
		]);
	});

	it("lets the message through where the judge fails, and logs why", () => {
		expect(stopJudged(Ask, { exit: 1 }).reason).toBe("");
		expect(calls()).toMatchObject([
			{ fallback: expect.stringContaining("exited"), found: { secret: "" } },
		]);
	});

	it("is not made for a message that leaves nothing with him", () => {
		const run = stopJudged(
			"Landed.\n\nresult: landed — nothing waits on you",
			buildMeaningPlan({ secret: buildFound("x") }),
			{ job: true },
		);
		expect(run.calls).toEqual([]);
		expect(calls()).toEqual([]);
	});
});
