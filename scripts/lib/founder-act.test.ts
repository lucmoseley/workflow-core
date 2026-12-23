// @vitest-environment node

import fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import HUMAN_BODIES from "../fixtures/takes-human-bodies.json" with {
	type: "json",
};
import { freshSandbox } from "./arbiter-testkit.ts";
import { readHuman } from "./founder-act.mts";
import { type JudgeFakePlan, judgeServe } from "./gate-judge-fake.ts";
import { readJsonl } from "./jsonl.js";
import { callLogPath, JUDGE_BOUND_MS } from "./judge-call.mts";
import { readRuleText } from "./rule-text.js";

const CLOSE = "\n\n**Close when:** done.";
const TICKET = {
	title: "Remove the old plugin",
	body: `**Outside Claude Code:** remove the old plugin.${CLOSE}`,
};
const SESSION = {
	reading: { whose: "session", surface: "none", why: "one command does it" },
};
const HIS = {
	reading: { whose: "founder", surface: "none", why: "it is his" },
};

let prompts: string[];
const read = (
	plan: Exclude<JudgeFakePlan, { hang: true }>,
	ticket: { title: string | null; body: string } = TICKET,
	leftMs = JUDGE_BOUND_MS,
) =>
	readHuman(
		ticket,
		{ route: "test", issue: 7, leftMs, env: {} },
		judgeServe(plan, prompts),
	);
const readFault = (...args: Parameters<typeof read>) => {
	const got = read(...args);
	return got.kind === "refused" ? got.found.fault : got.kind;
};
const logPath = () => callLogPath(".founder-act-calls.jsonl");

freshSandbox((sb) => {
	fs.mkdirSync(sb.dir, { recursive: true });
	vi.stubEnv("CLAUDE_PROJECT_DIR", sb.dir);
});
beforeEach(() => {
	prompts = [];
});

describe("the founder-act prompt (#8431)", () => {
	it("gives the founder-acts list as the rule file has it, and the ticket", () => {
		read(HIS);
		expect(prompts[0]).toContain(readRuleText("founder-acts").trim());
		expect(prompts[0]).toContain(`Title: ${TICKET.title}\n\n${TICKET.body}`);
	});

	it("carries the body's first 6,000 characters and no title line where none is known", () => {
		const body = TICKET.body.padEnd(6000, "a");
		read(HIS, { title: null, body: `${body}b` });
		expect(prompts[0]).toContain(`<ticket>\n${body}\n</ticket>`);
	});
});

describe("readHuman", () => {
	it.each([
		["an unknown owner", { whose: "nobody", surface: "none", why: "x" }],
		["an unknown surface", { whose: "founder", surface: "moon", why: "x" }],
		["no reason", { whose: "founder", surface: "none" }],
	])("leaves a ticket unread on a reply with %s", (_, reading) => {
		expect(read({ reading })).toMatchObject({
			kind: "unread",
			why: "the judge's reply did not fit its schema",
		});
	});

	it.each(HUMAN_BODIES)("$reason", ({ body, verdict, reading }) => {
		const got = read(reading ? { reading } : { exit: 1 }, { title: "t", body });
		expect(prompts).toHaveLength(reading ? 1 : 0);
		if (verdict === "pass")
			expect(["passed", "overridden"]).toContain(got.kind);
		else
			expect(got).toMatchObject({
				kind: "refused",
				found: { fault: verdict, why: reading?.why ?? null },
			});
	});

	it("says what an override cleared, and why it was written", () => {
		const got = read(SESSION, {
			...TICKET,
			body: `${TICKET.body}\n**Founder act override:** it needs his key`,
		});
		expect(got).toMatchObject({
			kind: "overridden",
			note: expect.stringMatching(
				/honoured \("it needs his key"\).*SESSION-STEP: "one command does it"/,
			),
		});
		expect(readJsonl(logPath())?.rows).toMatchObject([
			{ override: "it needs his key" },
		]);
	});

	it("lets the ticket through with a note where the call fails, and reads it next time", () => {
		expect(read({ exit: 124 })).toMatchObject({
			kind: "unread",
			why: expect.stringContaining("did not answer within 40 s"),
			note: expect.stringContaining("did not run: the judge did not answer"),
		});
		expect(readFault(SESSION)).toBe("SESSION-STEP");
		expect(prompts).toHaveLength(2);
	});

	it("makes no call in too little time", () => {
		expect(read(SESSION, TICKET, 4000)).toMatchObject({
			kind: "unread",
			why: expect.stringContaining("too little"),
		});
		expect(prompts).toEqual([]);
	});

	it("asks the model where the record of past readings cannot be read", () => {
		fs.mkdirSync(logPath(), { recursive: true });
		expect(readFault(SESSION)).toBe("SESSION-STEP");
		expect(prompts).toHaveLength(1);
	});

	it("reuses a recorded reading until the body changes", () => {
		read(SESSION);
		expect(readFault(HIS)).toBe("SESSION-STEP");
		const crlf = { ...TICKET, body: TICKET.body.replaceAll("\n", "\r\n") };
		expect(readFault(HIS, crlf)).toBe("SESSION-STEP");
		expect(prompts).toHaveLength(1);
		expect(readFault(HIS, { ...TICKET, body: `${TICKET.body} Now.` })).toBe(
			"passed",
		);
		expect(prompts).toHaveLength(2);
	});
});
