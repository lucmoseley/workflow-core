// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	acceptFaults,
	askedInComments,
	askedInTranscript,
	parseAccepts,
	pickAsked,
	unflaggedFaults,
} from "./approval-accepts.mts";
import { buildAsk, buildSaid, buildTyped } from "./approval-accepts-testkit.ts";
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

const CITED = buildAsk(3, "D12-1: too dear");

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

const BULK = [buildSaid(buildAsk(2)), buildSaid(CITED)];

describe("whether he has replied since the question (R8420-1)", () => {
	it.each([
		["no reply at all", []],
		["a machine's message", [buildNotice("Q3 yes")]],
		[
			"a queued machine message",
			[buildQueued("<task-notification>Q3 yes</task-notification>")],
		],
		["a slash command", [buildTyped("<command-name>/usage</command-name>")]],
		[
			"an interrupted turn",
			[buildTyped("[Request interrupted by user for tool use]")],
		],
		[
			"his own shell command",
			[buildTyped("<bash-input>git log --grep 'Q3 yes'</bash-input>")],
		],
		[
			"a reply given before it was asked again",
			[buildTyped("Q3 yes"), buildSaid(CITED)],
		],
	])("refuses on %s", (_name, after) => {
		expect(faultsOf(["D12-1"], [...BULK, ...after])).toEqual([
			expect.stringContaining("has not replied since Q3"),
		]);
	});

	it("refuses an approval with nothing declined before he replies", () => {
		expect(faultsOf([], [buildSaid(buildAsk(3))])).toEqual([
			expect.stringContaining("has not replied since Q3"),
		]);
	});

	it.each([
		[
			"one reply over two questions",
			[...BULK, buildTyped("Looks good, go ahead and launch")],
		],
		[
			"a reply after a question back",
			[
				buildSaid(CITED),
				buildTyped("did you check the spacing?"),
				buildSaid("Yes. Q3 above still stands."),
				buildTyped("fab, ship it"),
			],
		],
		["a reply queued mid-turn", [buildSaid(CITED), buildQueued("Yes")]],
	])("passes on %s", (_name, chat) => {
		expect(faultsOf(["D12-1"], chat)).toEqual([]);
	});

	it("refuses row ids with no question to name", () => {
		expect(faultsOf(["D12-1"], [], "")).toEqual([
			expect.stringContaining("takes --question <q>"),
		]);
	});
});

describe("whether the ids are the ones the question cited", () => {
	it.each([
		["none over a cited row", [], CITED, "cites D12-1"],
		[
			"none over a finding with no id",
			[],
			buildAsk(3, "small label: too dear"),
			"lists declined findings",
		],
		["an uncited row", ["D12-1", "D12-2"], CITED, "does not cite D12-2"],
		[
			"fewer rows than cited",
			["D12-1"],
			buildAsk(3, "D12-1: a", "D12-2: b"),
			"cites D12-2, which --accepts leaves out",
		],
		["rows over a block that said none", ["D12-1"], buildAsk(3), "said none"],
	])("refuses %s", (_name, ids, asking, said) => {
		expect(faultsOf(ids, [buildSaid(asking), buildTyped("Q3 yes")])).toEqual([
			expect.stringContaining(said),
		]);
	});

	it("takes a row recorded since for a finding listed without an id", () => {
		const asking = buildAsk(3, "D12-1: a", "small label: too dear");
		expect(
			faultsOf(["D12-1", "D12-2"], [buildSaid(asking), buildTyped("Q3 yes")]),
		).toEqual([]);
	});

	it("refuses none where the question's asking was not found", () => {
		expect(faultsOf([], [buildTyped("accept all")])).toEqual([
			expect.stringContaining("Q3's asking was not found"),
		]);
	});

	it.each([
		["an unknown id", "D12-7", "D12-7 is not a row of"],
		["a row already accepted", "D12-3", "D12-3 is accepted already, by R5-1"],
		["a row since fixed", "D12-4", "D12-4 is fixed already, by commit abc1234"],
	])("refuses %s", (_name, id, said) => {
		const rows = [
			...ROWS,
			{ ...buildDecline("D12-3"), acceptedBy: "R5-1" },
			{ ...buildDecline("D12-4"), fixedBy: "abc1234" },
		];
		const chat = [buildSaid(buildAsk(3, `${id}: a`)), buildTyped("Q3 yes")];
		expect(faultsOf([id], chat, "3", rows)).toEqual([
			expect.stringContaining(said),
		]);
	});

	it("refuses any ids where the newest Q3 is no approval", () => {
		const font = buildSaid("❓ **Q3** — Which font?");
		const chat = [buildSaid(CITED), font, buildTyped("Q3 yes")];
		for (const ids of [["D12-1"], []])
			expect(faultsOf(ids, chat)).toEqual([
				expect.stringContaining("carries no **Declined:** block"),
			]);
	});

	describe.each([
		["another approval already accepted", { acceptedBy: "R5-1" }],
		["a commit has since fixed", { fixedBy: "abc1234" }],
	])("where %s a cited row", (_closing, closed) => {
		const rows = [
			{ ...buildDecline("D12-1"), ...closed },
			buildDecline("D12-2"),
		];

		it.each([
			["the rows still open", ["D12-2"], buildAsk(3, "D12-1: a", "D12-2: b")],
			["none, with no row left open", [], CITED],
		])("takes %s", (_name, ids, asking) => {
			const chat = [buildSaid(asking), buildTyped("Q3 yes")];
			expect(faultsOf(ids, chat, "3", rows)).toEqual([]);
		});

		it("still refuses before he has replied", () => {
			expect(faultsOf([], BULK, "3", rows)).toEqual([
				expect.stringContaining("has not replied since Q3"),
			]);
		});
	});

	it("asks for --accepts only where the question carries the block", () => {
		const asked = (line: string) => [
			{ number: "3", lines: line.split("\n"), replies: [] },
		];
		expect(unflaggedFaults("3", asked(CITED))).toEqual([
			expect.stringContaining("takes --accepts"),
		]);
		expect(unflaggedFaults("3", asked("❓ **Q3** — Which font?"))).toEqual([]);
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

describe("askedInComments", () => {
	const askedOf = (posted: number[], ...bodies: string[]) =>
		askedInComments(
			[CITED, ...bodies].map((body, i) => ({
				id: i,
				login: "l",
				body,
				html_url: `https://github.com/a/b/issues/7#issuecomment-${i}`,
				created_at: "2026-12-21T10:00:00Z",
			})),
			"0",
			"3",
			new Set(posted),
		);
	const repliesTo = (posted: number[], ...bodies: string[]) =>
		askedOf(posted, ...bodies)?.replies;

	it.each([
		["leaves out a session's own comment", [1], ["Q3 yes", "ok"], ["ok"]],
		["leaves out another round", [], [buildAsk(4), "ok"], ["ok"]],
		["stops where Q3 is asked again", [], ["ok", CITED, "Q3 yes"], ["ok"]],
	])("%s", (_name, posted, bodies, replies) => {
		expect(repliesTo(posted, ...bodies)).toEqual(replies);
	});

	it("leaves out a comment from another account", () => {
		const buildComment = (id: number, login: string, body: string) => ({
			id,
			login,
			body,
			html_url: `https://github.com/a/b/issues/7#issuecomment-${id}`,
			created_at: "2026-12-21T10:00:00Z",
		});
		const comments = [
			buildComment(0, "l", CITED),
			buildComment(1, "some-bot", "Q3 yes"),
		];
		expect(askedInComments(comments, "0", "3", new Set())?.replies).toEqual([]);
	});
});

describe("pickAsked", () => {
	const buildAsked = (line: string) => ({
		number: "3",
		lines: [line],
		replies: [],
	});
	const issue = buildAsked("❓ **Q3** — Live?");
	const other = buildAsked("❓ **Q3** — Another matter?");

	it.each([
		["chat alone where no round is linked", null, other, [other]],
		["both where they ask the same", issue, issue, [issue, issue]],
		["the round alone where chat asked another Q3", issue, other, [issue]],
		["nothing where neither was found", null, null, []],
	])("takes %s", (_name, round, chat, want) => {
		expect(pickAsked(round, chat)).toEqual(want);
	});
});
