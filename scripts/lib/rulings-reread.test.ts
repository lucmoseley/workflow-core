// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { IssueComment } from "./issue-comments.mts";
import { askOf, type PaidRow } from "./rulings-owed.mts";
import {
	buildSearchQueries,
	type History,
	type LogRow,
	type Ports,
	parseHistory,
	parseJudgeReply,
	type RepoRegister,
	rereadPaid,
	type UnreadRegister,
} from "./rulings-reread.mts";

const ROUND = [
	"❓ **Q1** - **Which catches to add**:",
	"(A) Owe a record at filing.",
	"Confidence: 70% (60% - 80%). It covers the lost route.",
	"➡️ (A).",
	"",
	"**Hand-off:**",
	"- Base: abc",
].join("\n");
const QUESTION = ROUND.slice(0, ROUND.indexOf("\n\n**Hand-off:**"));
const DIGEST = askOf({ number: "1", lines: [ROUND.split("\n")[0] ?? ""] });
const URL = "https://github.com/acme/tracker/issues/7#issuecomment-1";
const WHY = "he asked why Q1 skips the adopters";
const BEFORE = "2026-12-15T11:00:00.000Z";
const AFTER = "2026-12-15T11:01:00.000Z";

const buildPaid = (over: Partial<PaidRow> = {}): PaidRow => ({
	source: `ask ${DIGEST}`,
	why: WHY,
	session: "s1",
	at: "2026-12-15T12:00:00.000Z",
	...over,
});

const buildComment = (id: number, body: string): IssueComment => ({
	id,
	login: "founder",
	body,
	html_url: `https://github.com/acme/tracker/issues/7#issuecomment-${id}`,
	created_at: "2026-12-15T10:00:00Z",
});

const line = (rec: object) => JSON.stringify(rec);
const assistant = (text: string, timestamp: string) =>
	line({
		type: "assistant",
		timestamp,
		message: { content: [{ type: "text", text }] },
	});
const user = (content: string, timestamp: string, extra: object = {}) =>
	line({ type: "user", timestamp, message: { content }, ...extra });

const reply = (structured: unknown, extra: object = {}) =>
	JSON.stringify({
		is_error: false,
		structured_output: structured,
		total_cost_usd: 0.01,
		usage: {
			input_tokens: 3,
			output_tokens: 40,
			cache_read_input_tokens: 15_000,
			cache_creation_input_tokens: 900,
		},
		...extra,
	});

const HOLDS = { verdict: "holds", ruling: "", reason: "a deferral" };
const MISSED = {
	verdict: "missed",
	ruling: "Every filing owes a record.",
	reason: "his own words add C",
};

const NO_HISTORY: History = { settled: new Set(), answers: new Map() };
const HELD = {
	id: "R614-1",
	statement: "Every filing owes a record or a none.",
	source: "tracker#3 Q1 (A)",
};
const REPO = {
	name: "widgets",
	tracker: "acme/tracker",
	binding: [HELD],
	elsewhere: [] as (RepoRegister | UnreadRegister)[],
};
const ELSEWHERE = {
	name: "workflow-core",
	tracker: "acme/core-tracker",
	binding: [
		{
			id: "R8315-1",
			statement: "Every filing owes a record.",
			source:
				"acme/core-tracker#8, https://github.com/acme/core-tracker/issues/8",
		},
	],
};
const NOT_HELD = { entry: "", reason: "no entry states it" };
const HELD_BY = { entry: HELD.id, reason: "R614-1 states the same rule" };

interface Seen {
	prompts: string[];
	filed: string[];
}

const judgeHolder =
	(holder: object): Ports["judge"] =>
	(prompt) =>
		parseJudgeReply(reply(prompt.includes("<question>") ? MISSED : holder));

const buildPorts = (seen: Seen, over: Partial<Ports> = {}): Ports => ({
	comments: () => [
		buildComment(1, ROUND),
		buildComment(2, "Do (A), and always C."),
	],
	transcript: () => null,
	posted: () => new Set(),
	search: () => [],
	judge: (prompt, schema) => {
		seen.prompts.push(prompt);
		return judgeHolder(NOT_HELD)(prompt, schema);
	},
	file: (_row, _title, body) => {
		seen.filed.push(body);
		return "acme/tracker#9";
	},
	now: () => "2026-12-20T00:00:00.000Z",
	...over,
});

function run(
	rows: PaidRow[],
	over: Partial<Ports> = {},
	history: History = NO_HISTORY,
	repo: typeof REPO = REPO,
): { read: LogRow[]; seen: Seen } {
	const seen: Seen = { prompts: [], filed: [] };
	return {
		read: rereadPaid(repo, rows, history, buildPorts(seen, over)),
		seen,
	};
}

const buildTranscript =
	(...recs: string[]) =>
	() =>
		recs.join("\n");

describe("rereadPaid", () => {
	it("reads only the payments that name no entry", () => {
		const { read } = run([
			buildPaid({ why: "R8133-2" }),
			buildPaid({ why: "R8133-2, R8133-3" }),
			buildPaid({ source: URL, why: "confirmation of R7862-1" }),
		]);
		expect(read.map((r) => r.source)).toEqual([URL]);
	});

	it("files a ticket quoting his answer where the judge finds a ruling", () => {
		const { read, seen } = run([buildPaid({ source: URL })]);
		expect(read[0]).toMatchObject({
			outcome: "missed",
			ruling: "Every filing owes a record.",
			filed: "acme/tracker#9",
			read: { answer: "Do (A), and always C." },
		});
		expect(seen.filed[0]).toContain("> Do (A), and always C.");
	});

	it("reads past the comments a session posted to his answer (#8339)", () => {
		const { read } = run([buildPaid({ source: URL })], {
			comments: () => [
				buildComment(1, ROUND),
				buildComment(2, "**Delegated decision:** x"),
				buildComment(3, "Do (A), and always C."),
			],
			posted: () => new Set([2]),
		});
		expect(read[0]).toMatchObject({
			read: { answer: "Do (A), and always C." },
		});
	});

	it("hands the judge the round to its hand-off and the answer, never the payer's why", () => {
		const { seen } = run([buildPaid({ source: URL })]);
		const prompt = seen.prompts[0] ?? "";
		expect(prompt).toContain(`<question>\n${QUESTION}\n</question>`);
		expect(prompt).toContain("<answer>\nDo (A), and always C.\n</answer>");
		expect(prompt).toContain("This is the weaker kind");
		expect(prompt).toContain("which records nothing new");
		expect(prompt).toContain("GitHub does not show whether he or an agent");
		expect(prompt).not.toContain(WHY);
	});

	it("takes a GitHub round's answer from his next chat prompt where the session has one", () => {
		const { read, seen } = run([buildPaid({ source: URL })], {
			transcript: buildTranscript(
				user("[refill loop] resume — the founder may be back.", AFTER),
				user("accept recommendation", AFTER),
			),
		});
		expect(read[0]).toMatchObject({
			read: {
				answer: "accept recommendation",
				where: `transcript, prompt at ${AFTER}`,
			},
		});
		expect(seen.prompts[0]).toContain("the first message he typed");
	});

	it("takes an ask's answer from the first prompt he typed, past injected and machine-written ones", () => {
		const { read } = run([buildPaid()], {
			transcript: buildTranscript(
				assistant(ROUND, BEFORE),
				user("Stop hook feedback: refused", AFTER, { isMeta: true }),
				user("[refill loop] resume — the founder may be back.", AFTER),
				user("I lean to (A), but why not D?", AFTER),
			),
		});
		expect(read[0]).toMatchObject({
			read: { answer: "I lean to (A), but why not D?" },
		});
	});

	it("reads his answer to a round shown again in the turn that pays it", () => {
		const { read } = run([buildPaid()], {
			transcript: buildTranscript(
				assistant(ROUND, BEFORE),
				user("Present all questions you want me to answer", AFTER),
				assistant(ROUND, "2026-12-15T11:59:00.000Z"),
			),
		});
		expect(read[0]).toMatchObject({
			read: { answer: "Present all questions you want me to answer" },
		});
	});

	it("reads an ask the transcript cannot answer on the issue its payment names", () => {
		const { read } = run([buildPaid({ issue: 7 })]);
		expect(read[0]?.outcome).toBe("missed");
	});

	it.each([
		["no transcript and no issue", {}],
		[
			"a round asked after the payment",
			{
				transcript: buildTranscript(
					assistant(ROUND, "2026-12-15T13:00:00.000Z"),
					user("accept", "2026-12-15T13:01:00.000Z"),
				),
			},
		],
	])("judges nothing for an ask with %s", (_, over) => {
		const { read, seen } = run([buildPaid()], over);
		expect(read[0]?.outcome).toBe("unresolved");
		expect(seen.prompts).toEqual([]);
	});

	it.each([
		["no reply", [buildComment(1, ROUND)]],
		[
			"another round as the reply",
			[buildComment(1, ROUND), buildComment(2, ROUND)],
		],
		[
			"a machine-written reply",
			[
				buildComment(1, ROUND),
				buildComment(2, "[refill loop] resume — the founder may be back."),
			],
		],
	])("leaves a GitHub round with %s unresolved", (_, comments) => {
		const { read } = run([buildPaid({ source: URL })], {
			comments: () => comments,
		});
		expect(read[0]?.outcome).toBe("unresolved");
	});

	it("files nothing it judges to hold", () => {
		const { read, seen } = run([buildPaid({ source: URL })], {
			judge: () => parseJudgeReply(reply(HOLDS)),
		});
		expect(read[0]?.outcome).toBe("holds");
		expect(seen.filed).toEqual([]);
	});

	it("counts an ask covered by the whole-round row its payment wrote beside it", () => {
		const whole = buildPaid({ source: URL, at: "2026-12-15T12:00:00.400Z" });
		const late = buildPaid({ source: URL, at: "2026-12-15T12:05:00.000Z" });
		const { read } = run([buildPaid(), whole], {
			judge: () => parseJudgeReply(reply(HOLDS)),
		});
		expect(read.map((r) => r.outcome)).toEqual(["covered", "holds"]);
		expect(run([buildPaid(), late]).read[0]?.outcome).not.toBe("covered");
		const other = buildPaid({ source: URL, session: "s2" });
		expect(run([buildPaid(), other]).read[0]?.outcome).not.toBe("covered");
	});

	it("judges one answer once, however many payments lead to it", () => {
		const twice = [
			buildPaid({ issue: 7 }),
			buildPaid({ issue: 7, at: "2026-12-15T12:30:00.000Z" }),
		];
		const { read, seen } = run(twice);
		expect(read.map((r) => r.outcome)).toEqual(["missed", "covered"]);
		expect(seen.prompts.filter((p) => p.includes("<question>"))).toHaveLength(
			1,
		);
	});

	it("files nothing for a ruling an in-force binding entry already holds, and logs that entry (#8164)", () => {
		const { read, seen } = run([buildPaid({ source: URL })], {
			judge: judgeHolder(HELD_BY),
		});
		expect(read[0]).toMatchObject({
			outcome: "held",
			entry: "R614-1",
			ruling: "Every filing owes a record.",
			detail: "R614-1 states the same rule",
			usage: { costUsd: 0.02 },
		});
		expect(seen.filed).toEqual([]);
	});

	it("hands the holder check the ruling and every binding entry, never his answer", () => {
		const { read, seen } = run([buildPaid({ source: URL })]);
		const check = seen.prompts[1] ?? "";
		expect(check).toContain(`${HELD.id} — ${HELD.statement}`);
		expect(check).toContain("<ruling>\nEvery filing owes a record.\n</ruling>");
		expect(check).not.toContain("always C");
		expect(read[0]).toMatchObject({
			outcome: "missed",
			usage: { costUsd: 0.02 },
		});
	});

	const message =
		"Stop this. I already told you yes. Don't ask me again, any of you.";
	const heldSame = { entry: "workflow-core:R8315-1", reason: "same matter" };
	const judgeSame =
		(seen: string[], same: object): Ports["judge"] =>
		(prompt) => {
			seen.push(prompt);
			if (prompt.includes("<question>")) return parseJudgeReply(reply(MISSED));
			return parseJudgeReply(
				reply(prompt.includes("<message>") ? same : NOT_HELD),
			);
		};
	const runSaid = (
		answer: string,
		{ body = `> ${answer}`, comment = "", issue = 8, same = heldSame } = {},
		search?: Ports["search"],
	) => {
		const prompts: string[] = [];
		const searched: (readonly string[])[] = [];
		const { read, seen } = run(
			[buildPaid({ source: URL })],
			{
				comments: (repo) =>
					repo === "acme/core-tracker"
						? [buildComment(3, comment)]
						: [buildComment(1, ROUND), buildComment(2, answer)],
				search:
					search ??
					((_phrase, trackers) => {
						searched.push(trackers);
						return [{ repo: "acme/core-tracker", issue, body }];
					}),
				judge: judgeSame(prompts, same),
			},
			NO_HISTORY,
			{ ...REPO, elsewhere: [ELSEWHERE] },
		);
		return { read: read[0], filed: seen.filed, prompts, searched };
	};

	it("logs held an answer quoted in a ticket whose entry the judge finds on the same matter (#8656)", () => {
		const { read, filed, prompts, searched } = runSaid(message, {
			body: `## Luc's words\r\n\r\n> ${message.replace("'", "\u2019")}\r\n\r\nmore`,
		});
		expect(read).toMatchObject({
			outcome: "held",
			entry: "workflow-core:R8315-1",
			usage: { costUsd: 0.02 },
		});
		expect(searched).toEqual([["acme/tracker", "acme/core-tracker"]]);
		expect(prompts).toHaveLength(2);
		expect(prompts[1]).not.toContain(HELD.statement);
		expect(filed).toEqual([]);
	});

	it("finds the quote in a comment of the cited ticket (#8656)", () => {
		const { read } = runSaid(message, { body: "", comment: `> ${message}` });
		expect(read).toMatchObject({ outcome: "held" });
	});

	it("goes on to the holder check where the quoting ticket's entry is about another matter (#8656)", () => {
		const { read, prompts } = runSaid(message, { same: NOT_HELD });
		expect(read).toMatchObject({
			outcome: "missed",
			usage: { costUsd: 0.03 },
		});
		expect(prompts).toHaveLength(3);
	});

	it.each([
		["a ticket no entry cites quotes it", message, { issue: 80 }],
		[
			"the quote holds more than his answer",
			message,
			{ body: `> ${message} So.` },
		],
		["the ticket names it outside a quote", message, { body: message }],
		["it is too short to identify", "Yes, go ahead.", {}],
	])("asks only the holder check where %s (#8656)", (_case, said, ticket) => {
		const { read, prompts } = runSaid(said, ticket);
		expect(read).toMatchObject({ outcome: "missed" });
		expect(prompts).toHaveLength(2);
	});

	it("fails the payment, keeping what it spent, where the search fails (#8656)", () => {
		const { read, filed } = runSaid(message, {}, () => {
			throw new Error("HTTP 403");
		});
		expect(read).toMatchObject({
			outcome: "failed",
			detail: "the tracker search failed: HTTP 403",
			usage: { costUsd: 0.01 },
		});
		expect(filed).toEqual([]);
	});

	it("logs held a ruling another adopter's register holds, though the payment names nothing of it (#8656)", () => {
		const { read, seen } = run(
			[buildPaid({ source: URL, why: "already recorded as R614-1" })],
			{
				judge: judgeHolder({ entry: "workflow-core:R8315-1", reason: "same" }),
			},
			NO_HISTORY,
			{ ...REPO, elsewhere: [ELSEWHERE] },
		);
		expect(read[0]).toMatchObject({
			outcome: "held",
			entry: "workflow-core:R8315-1",
		});
		expect(seen.filed).toEqual([]);
	});

	it("hands the holder check its own entries and every readable register's, those qualified, past one that could not be read (#8656)", () => {
		const { read, seen } = run(
			[buildPaid({ source: URL, why: "gadgets's scripts settle it" })],
			{},
			NO_HISTORY,
			{
				...REPO,
				elsewhere: [
					ELSEWHERE,
					{ name: "gadgets", tracker: "acme/gadgets", fault: "fetch failed" },
				],
			},
		);
		expect(read[0]).toMatchObject({ outcome: "missed" });
		expect(seen.filed).toHaveLength(1);
		expect(seen.prompts[1]).toContain(`${HELD.id} — ${HELD.statement}`);
		expect(seen.prompts[1]).toContain(
			"workflow-core:R8315-1 — Every filing owes a record.",
		);
	});

	const onCoreTracker =
		"https://github.com/acme/core-tracker/issues/7#issuecomment-1";

	it.each([
		{
			by: "its tracker",
			row: buildPaid({ source: URL, why: "see acme/core-tracker#8315" }),
			over: {},
		},
		{
			by: "its round's tracker",
			row: buildPaid({ source: onCoreTracker }),
			over: {
				comments: () => [
					{ ...buildComment(1, ROUND), html_url: onCoreTracker },
					buildComment(2, "Do (A), and always C."),
				],
			},
		},
	])(
		"logs failed, filing nothing, a payment naming by $by a register that could not be read (#8342)",
		({ row, over }) => {
			const { read, seen } = run([row], over, NO_HISTORY, {
				...REPO,
				elsewhere: [
					{
						name: "workflow-core",
						tracker: "acme/core-tracker",
						fault: "fetch failed",
					},
				],
			});
			expect(read[0]).toMatchObject({ outcome: "failed" });
			expect(read[0]?.detail).toContain("workflow-core");
			expect(seen.filed).toEqual([]);
		},
	);

	it("asks no holder check where the repo holds no binding entry", () => {
		const { read, seen } = run([buildPaid({ source: URL })], {}, NO_HISTORY, {
			...REPO,
			binding: [],
		});
		expect(seen.prompts).toHaveLength(1);
		expect(read[0]?.outcome).toBe("missed");
	});

	it("files the ticket where the holder check names no in-force binding entry", () => {
		const { read, seen } = run([buildPaid({ source: URL })], {
			judge: judgeHolder({ entry: "R9-9", reason: "it matches" }),
		});
		expect(read[0]).toMatchObject({ outcome: "missed" });
		expect(seen.filed).toHaveLength(1);
	});

	it("skips what an earlier run settled, and retries what it could not", () => {
		const rows = [buildPaid({ source: URL }), buildPaid({ session: "s2" })];
		const logged = JSON.parse(JSON.stringify(run(rows).read));
		const history = parseHistory(logged);
		expect(run(rows, {}, history).read.map((r) => r.outcome)).toEqual([
			"unresolved",
		]);
		const held = run([buildPaid({ source: URL })], {
			judge: judgeHolder(HELD_BY),
		}).read;
		const after = parseHistory(JSON.parse(JSON.stringify(held)));
		expect(run([buildPaid({ source: URL })], {}, after).read).toEqual([]);
	});

	it("logs a verdict off its schema as failed", () => {
		const { read } = run([buildPaid({ source: URL })], {
			judge: () => parseJudgeReply(reply({ verdict: "maybe" })),
		});
		expect(read[0]).toMatchObject({
			outcome: "failed",
			detail: "the judge's reply did not fit its schema",
		});
	});

	it("logs a payment whose reading throws as failed and reads on", () => {
		const { read } = run([buildPaid({ source: URL }), buildPaid()], {
			comments: () => {
				throw new Error("gh is down");
			},
		});
		expect(read[0]).toMatchObject({ outcome: "failed", detail: "gh is down" });
		expect(read).toHaveLength(2);
	});
});

describe("buildSearchQueries", () => {
	it("joins at most six trackers a query and drops the phrase's own quote marks", () => {
		const trackers = ["a/1", "a/2", "a/3", "a/4", "a/5", "a/6", "a/7"];
		const [first, second] = buildSearchQueries('say "no" twice', trackers);
		expect(first?.match(/ OR /g)).toHaveLength(5);
		expect(second).toBe('"say  no  twice" is:issue (repo:a/7)');
	});

	it("cuts a long phrase at a word", () => {
		const [query] = buildSearchQueries("word ".repeat(80).trim(), ["a/1"]);
		expect(query).toBe(`"${"word ".repeat(40).trim()}" is:issue (repo:a/1)`);
	});
});

describe("parseJudgeReply", () => {
	it("reads the structured output and the call's tokens and cost", () => {
		expect(parseJudgeReply(reply(HOLDS))).toEqual({
			output: HOLDS,
			usage: {
				inputTokens: 3,
				outputTokens: 40,
				cacheReadTokens: 15_000,
				cacheWriteTokens: 900,
				costUsd: 0.01,
			},
		});
	});

	it.each([
		["not JSON", "nope"],
		["with no structured output", reply(undefined)],
		["a failed call", reply(null, { is_error: true, result: "overloaded" })],
	])("gives a reason for a reply %s", (_, stdout) => {
		expect(parseJudgeReply(stdout)).toHaveProperty("why");
	});
});
