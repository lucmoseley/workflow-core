// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	acceptFaults,
	askedInTranscript,
	parseAccepts,
} from "./approval-accepts.mts";
import type { DeclineRow } from "./declines.mts";

const buildDecline = (id: string, finding = "f"): DeclineRow => ({
	id,
	ticket: 12,
	paths: ["site/a.html"],
	route: "code-review",
	finding,
	criterion: "",
	effect: "",
	disposition: "declined",
	reason: "too dear",
	owner: "",
	acceptedBy: "",
	reviewPoint: "",
	workaround: "",
	link: "",
	date: "2026-12-21",
});

const ask = (...items: string[]) =>
	`❓ **Q3** — May the page go live?\n\n**Declined:** \`site/a.html\`${
		items.length > 0 ? `\n${items.map((i) => `- ${i}`).join("\n")}` : " — none"
	}\n`;
const CITED = ask("D12-1: too dear");

const buildSaid = (text: string) => ({
	type: "assistant",
	message: { content: [{ type: "text", text }] },
});
const buildTyped = (content: string) => ({
	type: "user",
	origin: { kind: "human" },
	message: { content },
});
const buildQueued = (prompt: string) => ({
	type: "attachment",
	attachment: { type: "queued_command", commandMode: "prompt", prompt },
});
const buildNotice = (text: string) => ({
	type: "user",
	message: { content: `<task-notification>${text}</task-notification>` },
});

const ROWS = [buildDecline("D12-1"), buildDecline("D12-2")];

const faultsOf = (
	ids: string[],
	transcript: object[],
	question = "3",
	rows = ROWS,
) => {
	const text = transcript.map((r) => JSON.stringify(r)).join("\n");
	const asked = askedInTranscript(text, question);
	return acceptFaults({ rows, ids, question, asked: asked ? [asked] : [] });
};

describe("whether his reply names the question (R8384-1)", () => {
	it.each([
		["a bulk yes", [buildTyped("accept all")]],
		[
			"a range over it",
			[buildTyped("accept Q1–Q3"), buildTyped("yes to Q1 to 4")],
		],
		["another question's number", [buildTyped("Q30 yes, and Q1")]],
		["a machine's message naming it", [buildNotice("Q3 yes")]],
		[
			"a queued machine message naming it",
			[buildQueued("<task-notification>Q3")],
		],
		["no reply at all", []],
		[
			"a reply given before it was asked again",
			[buildTyped("Q3 yes"), buildSaid(CITED)],
		],
	])("refuses on %s", (_name, after) => {
		expect(faultsOf(["D12-1"], [buildSaid(CITED), ...after])).toEqual([
			expect.stringContaining("names Q3"),
		]);
	});

	it.each([
		["the same reply", [buildTyped("accept all, q3 too")]],
		["its number and letter", [buildTyped("Q3B")]],
		["its number before a dash", [buildTyped("Q3 - 2 changes, but yes")]],
		[
			"a later reply",
			[
				buildTyped("accept all"),
				buildSaid("Q3 needs its own yes."),
				buildTyped("Q3: yes"),
			],
		],
		["a reply queued mid-turn", [buildQueued("Q3 yes")]],
	])("passes on %s", (_name, after) => {
		expect(faultsOf(["D12-1"], [buildSaid(CITED), ...after])).toEqual([]);
	});

	it("refuses row ids with no question to name", () => {
		expect(faultsOf(["D12-1"], [], "")).toEqual([
			expect.stringContaining("takes --question <q>"),
		]);
	});
});

describe("whether the ids are the ones the question cited", () => {
	it.each([
		["none over a listed finding", [], CITED, "lists declined findings"],
		["an uncited row", ["D12-1", "D12-2"], CITED, "does not cite D12-2"],
		[
			"fewer rows than cited",
			["D12-1"],
			ask("D12-1: a", "D12-2: b"),
			"cites D12-2, which --accepts leaves out",
		],
		["rows over a block that said none", ["D12-1"], ask(), "said none"],
	])("refuses %s", (_name, ids, asking, said) => {
		expect(faultsOf(ids, [buildSaid(asking), buildTyped("Q3 yes")])).toEqual([
			expect.stringContaining(said),
		]);
	});

	it("takes a row recorded since for a finding listed without an id", () => {
		const asking = ask("D12-1: a", "small label: too dear");
		expect(
			faultsOf(["D12-1", "D12-2"], [buildSaid(asking), buildTyped("Q3 yes")]),
		).toEqual([]);
	});

	it("refuses an id two different findings share", () => {
		const twins = [buildDecline("D12-1"), buildDecline("D12-1", "g")];
		const chat = [buildSaid(CITED), buildTyped("Q3 yes")];
		expect(faultsOf(["D12-1"], chat, "3", twins)).toEqual([
			expect.stringContaining("D12-1 names 2 different rows"),
		]);
	});
});

describe("parseAccepts", () => {
	it.each([
		["none", [], 0],
		["D12-1, D9-2,D12-1", ["D12-1", "D9-2"], 0],
		["12-1", ["12-1"], 1],
		[" ", [], 1],
	])("reads %j", (raw, ids, count) => {
		const faults: string[] = [];
		expect(parseAccepts(raw, faults)).toEqual(ids);
		expect(faults).toHaveLength(count);
	});
});
