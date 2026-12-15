// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { IssueComment } from "./issue-comments.mts";
import { askOf } from "./rulings-owed.mts";
import {
	buildPrompt,
	coveringRow,
	isNonePayment,
	type PaidRow,
	type Ports,
	parseVerdict,
	reread,
	roundOfAskInTranscript,
	roundOfComment,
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
const DIGEST = askOf({ number: "1", lines: [ROUND.split("\n")[0] ?? ""] });
const URL = "https://github.com/acme/tracker/issues/7#issuecomment-1";

const buildPaid = (over: Partial<PaidRow> = {}): PaidRow => ({
	source: `ask ${DIGEST}`,
	why: "he asked why Q1 skips the adopters",
	session: "s1",
	at: "2026-12-15T12:00:00.000Z",
	...over,
});

const buildComment = (id: number, body: string): IssueComment => ({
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

describe("isNonePayment", () => {
	it.each([
		["R8133-2", false],
		["R8133-2, R8133-3", false],
		["confirmation of R7862-1", true],
		["unanswered: the founder asked a question back", true],
	])("reads %j as none: %s", (why, none) => {
		expect(isNonePayment(buildPaid({ why }))).toBe(none);
	});
});

describe("coveringRow", () => {
	it("pairs an ask with the whole-round row its payment wrote beside it", () => {
		const whole = buildPaid({ source: URL, at: "2026-12-15T12:00:00.400Z" });
		expect(coveringRow(buildPaid(), [buildPaid(), whole])).toBe(whole);
	});

	it("pairs nothing written apart or by another session", () => {
		const late = buildPaid({ source: URL, at: "2026-12-15T12:05:00.000Z" });
		const other = buildPaid({ source: URL, session: "s2" });
		expect(coveringRow(buildPaid(), [late, other])).toBeNull();
	});
});

describe("roundOfComment", () => {
	it("reads the round up to its hand-off and the comment after it as the answer", () => {
		const r = roundOfComment(
			[buildComment(1, ROUND), buildComment(2, "accept recommendation")],
			URL,
		);
		expect(r).toEqual({
			round: {
				question: ROUND.slice(0, ROUND.indexOf("\n\n**Hand-off:**")),
				answer: "accept recommendation",
				where: "https://github.com/acme/tracker/issues/7#issuecomment-2",
			},
		});
	});

	it.each([
		["no reply", [buildComment(1, ROUND)]],
		[
			"another round as the reply",
			[buildComment(1, ROUND), buildComment(2, ROUND)],
		],
	])("leaves %s unresolved", (_, comments) => {
		expect(roundOfComment(comments, URL)).toHaveProperty("unresolved");
	});
});

describe("roundOfAskInTranscript", () => {
	const before = "2026-12-15T11:00:00.000Z";
	const after = "2026-12-15T11:01:00.000Z";

	it("takes the first prompt after the round, past injected ones", () => {
		const text = [
			assistant(ROUND, before),
			user("Stop hook feedback: refused", after, { isMeta: true }),
			user("I lean to (A), but why not D?", after),
		].join("\n");
		const r = roundOfAskInTranscript(text, DIGEST, buildPaid().at);
		expect(r).toMatchObject({
			round: { answer: "I lean to (A), but why not D?" },
		});
	});

	it("reads a machine-written prompt after the round as no answer", () => {
		const text = [
			assistant(ROUND, before),
			user("[refill loop] resume — the founder may be back.", after),
		].join("\n");
		expect(roundOfAskInTranscript(text, DIGEST, buildPaid().at)).toEqual({
			unresolved: `the prompt after the round ${DIGEST} is machine-written`,
		});
	});

	it("ignores a round asked after the payment", () => {
		const text = [
			assistant(ROUND, "2026-12-15T13:00:00.000Z"),
			user("accept", "2026-12-15T13:01:00.000Z"),
		].join("\n");
		expect(roundOfAskInTranscript(text, DIGEST, buildPaid().at)).toHaveProperty(
			"unresolved",
		);
	});
});

describe("buildPrompt", () => {
	it("hands the judge the round and answer, the weaker yes, and never the payer's why", () => {
		const prompt = buildPrompt({
			question: "❓ **Q1** Which?",
			answer: "yes",
			where: "x",
		});
		expect(prompt).toContain("<question>\n❓ **Q1** Which?\n</question>");
		expect(prompt).toContain("<answer>\nyes\n</answer>");
		expect(prompt).toContain("This is the weaker kind");
		expect(prompt).not.toContain(buildPaid().why);
	});
});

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

describe("parseVerdict", () => {
	it("reads the verdict and the call's tokens and cost", () => {
		const verdict = { verdict: "holds", ruling: "", reason: "a question back" };
		expect(parseVerdict(reply(verdict))).toEqual({
			verdict,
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
		["off its schema", reply({ verdict: "maybe" })],
		["a failed call", reply(null, { is_error: true, result: "overloaded" })],
	])("gives a reason for a reply %s", (_, stdout) => {
		expect(parseVerdict(stdout)).toHaveProperty("why");
	});
});

describe("reread", () => {
	const buildPorts = (over: Partial<Ports> = {}): Ports => ({
		comments: () => [
			buildComment(1, ROUND),
			buildComment(2, "Do (A), and always C."),
		],
		transcript: () => null,
		judge: () =>
			parseVerdict(
				reply({
					verdict: "missed",
					ruling: "Every filing owes a record.",
					reason: "his own words add C",
				}),
			),
		file: () => "acme/tracker#9",
		now: () => "2026-12-20T00:00:00.000Z",
		...over,
	});
	const repo = { name: "widgets", tracker: "acme/tracker" };

	it("files a ticket where the judge finds a ruling the none missed", () => {
		const bodies: string[] = [];
		const row = buildPaid({ source: URL });
		const read = reread(
			repo,
			row,
			[row],
			buildPorts({
				file: (_, body) => {
					bodies.push(body);
					return "acme/tracker#9";
				},
			}),
		);
		expect(read).toMatchObject({
			outcome: "missed",
			ruling: "Every filing owes a record.",
			filed: "acme/tracker#9",
		});
		expect(bodies[0]).toContain("> Do (A), and always C.");
	});

	it("reads an ask the transcript cannot answer on the issue its payment names", () => {
		const read = reread(repo, buildPaid({ issue: 7 }), [], buildPorts());
		expect(read.outcome).toBe("missed");
	});

	it("judges nothing it cannot resolve, and files nothing it judges to hold", () => {
		let judged = 0;
		const counting = buildPorts({
			judge: () => {
				judged++;
				return parseVerdict(
					reply({ verdict: "holds", ruling: "", reason: "a deferral" }),
				);
			},
			file: () => {
				throw new Error("filed");
			},
		});
		expect(reread(repo, buildPaid(), [], counting).outcome).toBe("unresolved");
		expect(judged).toBe(0);
		expect(reread(repo, buildPaid({ source: URL }), [], counting).outcome).toBe(
			"holds",
		);
	});
});
