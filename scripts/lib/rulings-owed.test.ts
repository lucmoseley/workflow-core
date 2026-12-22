// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import {
	addDebt,
	answeredRoundFault,
	askSource,
	delegatedSource,
	githubDebt,
	lastReply,
	payDebt,
	pointerDebt,
	readAnsweredIds,
	readOwed,
	readRecordedAt,
	roundDebt,
} from "./rulings-owed.mts";
import { PAID_REL } from "./rulings-paths.mts";
import { buildEntry, buildRegister } from "./rulings-testkit.ts";

const HOOK = path.resolve(__dirname, "../mark-ruling-owed.mts");

const runHook = (payload: object) =>
	keptSpawn("boundary").spawnSync(process.execPath, [HOOK], {
		cwd: dir,
		input: JSON.stringify(payload),
		encoding: "utf8",
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: dir,
			WFC_REPO_ROOT: dir,
			CLAUDE_CONFIG_DIR: path.join(dir, "config"),
		},
	});

let dir: string;
beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "owed-")));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ROUND =
	"Findings.\n\n❓ **Q1** — Key shape?\n\n(A) Repo and issue.\n\n❓ **Q2** — Log level?\n\n(A) Info.";

const turn = (type: string, text: string, extra: object = {}) =>
	JSON.stringify({
		type,
		message: { content: [{ type: "text", text }] },
		...extra,
	});
const transcript = (...rows: string[]) => `${rows.join("\n")}\n`;

describe("the round a founder's message answers", () => {
	it.each([
		[
			"the last reply, with the new prompt not yet written",
			transcript(turn("user", "go"), turn("assistant", ROUND)),
		],
		[
			"the last reply, with the new prompt already written",
			transcript(turn("assistant", ROUND), turn("user", "A, A")),
		],
		[
			"the reply after a tool call, skipping a subagent's turn",
			transcript(
				turn("user", "tool result"),
				turn("assistant", ROUND),
				turn("assistant", "side", { isSidechain: true }),
			),
		],
	])("reads %s", (_, text) => {
		expect(lastReply(text)).toBe(ROUND);
	});

	it("owes one entry per question, named by number", () => {
		const debt = roundDebt(ROUND);
		expect(debt?.cause).toBe("round");
		expect(debt?.questions).toEqual(["1", "2"]);
	});

	it("owes nothing for a reply holding no round marker", () => {
		expect(roundDebt("Done: tests pass.")).toBeNull();
	});
});

describe("a resumed reply that points at its round by number", () => {
	it.each([
		[
			"one question",
			"needs input: Q2 above — log level — waits on you: #9",
			["2"],
		],
		[
			"a range",
			"needs input: Q1–Q3 above — the shape — waits on you: #9",
			["1", "2", "3"],
		],
		[
			"a list",
			"needs input: Q1, Q2 and Q4 above — waits on you: #9",
			["1", "2", "4"],
		],
		[
			"a bolded or slashed list",
			"needs input: **Q1**/`Q2` above — waits on you: #9",
			["1", "2"],
		],
	])("owes each question %s names, #7852", (_, reply, questions) => {
		expect(pointerDebt(reply, [], "")).toMatchObject({
			cause: "round",
			questions,
		});
	});

	it("owes only the pointed questions no owed round already asks", () => {
		const owed = [
			{ cause: "round" as const, source: "r", questions: ["1"], at: "t" },
		];
		expect(
			pointerDebt("needs input: Q1–Q2 above", owed, "")?.questions,
		).toEqual(["2"]);
		expect(pointerDebt("needs input: Q1 above", owed, "")).toBeNull();
	});

	it("carries the asks of the round it points at, so GitHub's copy reads as paid, #7856", () => {
		const reply = "needs input: Q2 above — waits on you: #9";
		const text = transcript(
			turn("assistant", "❓ **Q2** — An older round?"),
			turn("user", "later"),
			turn("assistant", ROUND),
			turn("user", "resume"),
			turn("assistant", "❓ **Q2** — A subagent's round?", {
				isSidechain: true,
			}),
			turn("assistant", reply),
		);
		const ask = roundDebt(ROUND)?.asks?.["2"];
		expect(ask).toBeDefined();
		expect(pointerDebt(reply, [], text)?.asks).toStrictEqual({ "2": ask });
	});

	it("takes the asks from the newest round printing every pointed question", () => {
		const reply = "needs input: Q1–Q2 above — waits on you: #9";
		const text = transcript(
			turn("assistant", ROUND),
			turn("user", "later"),
			turn("assistant", "❓ **Q2** — A newer, lone question?"),
			turn("assistant", reply),
		);
		expect(pointerDebt(reply, [], text)?.asks).toStrictEqual(
			roundDebt(ROUND)?.asks,
		);
	});

	it.each([
		["a reply naming a question in passing", "Recorded Q2 above as R9-1."],
		["a lower-case pointer", "needs input: q2 above"],
		["a reply that prints its round", ROUND],
	])("owes nothing for %s", (_, reply) => {
		expect(pointerDebt(reply, [], "")).toBeNull();
	});
});

describe("paying an owed entry", () => {
	const owe = () =>
		addDebt("s1", { cause: "round", source: "r", questions: ["1", "2"] }, dir);

	it("pays question by question, dropping the debt with its last", () => {
		owe();
		expect(payDebt("s1", { question: "2" }, dir)).toMatchObject({
			paid: { source: "r" },
		});
		expect(readOwed("s1", dir)[0]?.questions).toEqual(["1"]);
		payDebt("s1", { question: "1" }, dir);
		expect(readOwed("s1", dir)).toEqual([]);
	});

	it("refuses a question no owed round asks, naming the owed ones", () => {
		owe();
		const r = payDebt("s1", { question: "3" }, dir);
		expect(r).toEqual({
			why: "no owed round asks Q3; owed: an answered round (r), questions still unrecorded: Q1, Q2",
		});
	});

	it("pays a reversal only by a reversal, never by a question's answer", () => {
		addDebt("s1", { cause: "reversal", source: "prose x", questions: [] }, dir);
		expect(payDebt("s1", { question: "1" }, dir)).toHaveProperty("why");
		expect(payDebt("s1", { cause: "reversal" }, dir)).toMatchObject({
			paid: { source: "prose x" },
		});
	});

	it("leaves a 'you decide' owed to its issue's delegated decision alone", () => {
		addDebt(
			"s1",
			{ cause: "delegated", source: delegatedSource(7), questions: [] },
			dir,
		);
		expect(payDebt("s1", { cause: "reversal" }, dir)).toHaveProperty("why");
		expect(payDebt("s1", { cause: "delegated", issue: 8 }, dir)).toHaveProperty(
			"why",
		);
		expect(payDebt("s1", { cause: "delegated", issue: 7 }, dir)).toHaveProperty(
			"paid",
		);
	});

	it("keeps a debt whose cause a newer tree added when it pays another (#8140)", () => {
		addDebt(
			"s1",
			{ cause: "from-a-newer-tree", source: "n", questions: [] },
			dir,
		);
		addDebt("s1", { cause: "reversal", source: "prose x", questions: [] }, dir);
		payDebt("s1", { cause: "reversal" }, dir);
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ cause: "from-a-newer-tree", source: "n" }),
		]);
	});

	it("records one debt per source, however often the hook fires", () => {
		owe();
		expect(owe()).toBe(false);
		expect(readOwed("s1", dir)).toHaveLength(1);
	});
});

describe("a round answered on GitHub alone", () => {
	const buildComment = (n: number, body: string, day = "2026-12-01") => ({
		id: n,
		login: "founder",
		body,
		html_url: `https://github.com/acme/w/issues/9#issuecomment-${n}`,
		created_at: `${day}T10:00:00Z`,
	});
	const empty = buildRegister([], {});
	const none = new Set<number>();

	it("owes the last round a later comment answers", () => {
		const debt = githubDebt(
			9,
			[buildComment(1, ROUND), buildComment(2, "A then B")],
			empty,
			{ paid: new Map(), posted: none },
		);
		expect(debt).toEqual({
			cause: "github",
			source: buildComment(1, "").html_url,
			questions: ["1", "2"],
			asks: roundDebt(ROUND)?.asks,
		});
	});

	it.each([
		[
			"an unanswered round",
			[buildComment(1, "x"), buildComment(2, ROUND)],
			empty,
			new Map<string, string>(),
		],
		[
			"a round only another account commented on (#8420)",
			[buildComment(1, ROUND), { ...buildComment(2, "A"), login: "a-bot" }],
			empty,
			new Map<string, string>(),
		],
		[
			"no round at all",
			[buildComment(1, "x"), buildComment(2, "y")],
			empty,
			new Map<string, string>(),
		],
		[
			"a round the register cites by link",
			[buildComment(1, ROUND), buildComment(2, "A")],
			buildRegister(
				[
					buildEntry("R1", {
						source: `acme/w#9 Q1 (A), ${buildComment(1, "").html_url}`,
					}),
				],
				{},
			),
			new Map<string, string>(),
		],
		[
			"a round the register cites by issue since that day",
			[buildComment(1, ROUND), buildComment(2, "A")],
			buildRegister(
				[buildEntry("R1", { source: "acme/w#9 Q1 (A)", date: "2026-12-02" })],
				{},
			),
			new Map<string, string>(),
		],
		[
			"a round paid with --none",
			[buildComment(1, ROUND), buildComment(2, "A")],
			empty,
			new Map([[buildComment(1, "").html_url, "2026-12-02T09:00:00.000Z"]]),
		],
	])("owes nothing for %s", (_, comments, reg, paid) => {
		expect(githubDebt(9, comments, reg, { paid, posted: none })).toBeNull();
	});

	const asksPaid = (
		reply: string,
		qs: string[],
		at = "2026-12-01T10:05:00.000Z",
	) =>
		new Map(qs.map((q) => [askSource(roundDebt(reply)?.asks?.[q] ?? ""), at]));
	const posted = `Posted here too.\n\n${ROUND.replace("Findings.", "").replaceAll("❓ **", "❓**").replace(" — Key shape", " - key Shape")}`;

	it.each([
		["after it was posted", "2026-12-01T10:05:00.000Z"],
		[
			"just before it, by this machine's lagging clock",
			"2026-12-01T09:58:00.000Z",
		],
	])(
		"owes nothing for a round answered in chat whose every question was paid %s (#7854)",
		(_, at) => {
			expect(
				githubDebt(9, [buildComment(1, posted), buildComment(2, "A")], empty, {
					paid: asksPaid(ROUND, ["1", "2"], at),
					posted: none,
				}),
			).toBeNull();
		},
	);

	it.each([
		["only some of its questions were paid", asksPaid(ROUND, ["1"])],
		[
			"another round's questions were paid",
			asksPaid("❓ **Q1** — Other?\n\n❓ **Q2** — Else?", ["1", "2"]),
		],
		[
			"its questions were paid before it was posted, past the clock allowance",
			asksPaid(ROUND, ["1", "2"], "2026-12-01T09:50:00.000Z"),
		],
	])("still owes a round where %s", (_, paid) => {
		expect(
			githubDebt(9, [buildComment(1, posted), buildComment(2, "A")], empty, {
				paid,
				posted: none,
			}),
		).not.toBeNull();
	});

	describe("where every session posts under the founder's login (#8339)", () => {
		const timeline = [
			buildComment(1, ROUND),
			buildComment(2, "**Delegated decision:**\n\n- Id: R1056-1"),
			buildComment(3, "**Review of** abc123: two findings fixed."),
		];

		it("owes nothing where every comment after the round is the session's own", () => {
			expect(
				githubDebt(9, timeline, empty, {
					paid: new Map(),
					posted: new Set([1, 2, 3]),
				}),
			).toBeNull();
		});

		it("owes the round where one comment after it no session posted", () => {
			expect(
				githubDebt(9, timeline, empty, {
					paid: new Map(),
					posted: new Set([1, 3]),
				}),
			).toMatchObject({ cause: "github", questions: ["1", "2"] });
		});

		it("reads the first comment no session posted as the reply", () => {
			const comments = [...timeline, buildComment(4, "A then B")];
			expect(
				answeredRoundFault("1", comments, "1", new Set([1, 2, 3])),
			).toBeNull();
			expect(answeredRoundFault("1", timeline, "1", new Set([1, 2, 3]))).toBe(
				"no reply follows comment 1",
			);
		});

		it("still refuses a later round as the reply, though the session posted it", () => {
			const comments = [
				buildComment(1, ROUND),
				buildComment(2, "**Delegated decision:** x"),
				buildComment(3, ROUND),
				buildComment(4, "A"),
			];
			expect(
				answeredRoundFault("1", comments, "1", new Set([1, 2, 3])),
			).toContain("another round, not a reply");
		});
	});
});

describe("the prompt hook's entry", () => {
	const fire = (prompt: string, text: string) => {
		const file = path.join(dir, "t.jsonl");
		fs.writeFileSync(file, text);
		return runHook({
			session_id: "s9",
			prompt,
			transcript_path: file,
		});
	};

	it("marks an entry owed when the founder answers a round, printing nothing", () => {
		const r = fire("A then B", transcript(turn("assistant", ROUND)));
		expect(r.stdout).toBe("");
		expect(readOwed("s9", dir)[0]?.questions).toEqual(["1", "2"]);
	});

	it("marks the pointed questions owed when the founder answers after a resume pointer, #7852", () => {
		fire(
			"accept recommendations",
			transcript(
				turn("assistant", ROUND),
				turn("user", "resume"),
				turn("assistant", "needs input: Q1–Q2 above — waits on you: #9"),
			),
		);
		expect(readOwed("s9", dir)[0]?.questions).toEqual(["1", "2"]);
	});

	it("marks nothing for a message after a reply with no round", () => {
		fire("thanks", transcript(turn("assistant", "Done.")));
		expect(readOwed("s9", dir)).toEqual([]);
	});

	it("fails open, owing nothing, where the transcript is missing", () => {
		const r = runHook({
			session_id: "s9",
			prompt: "A then B",
			transcript_path: path.join(dir, "gone.jsonl"),
		});
		expect(r.status).toBe(0);
		expect(readOwed("s9", dir)).toEqual([]);
	});

	it("marks nothing for a harness-written prompt", () => {
		fire(
			"<task-notification>done</task-notification>",
			transcript(turn("assistant", ROUND)),
		);
		expect(readOwed("s9", dir)).toEqual([]);
	});
});

describe("the entries his answers made (#8445)", () => {
	const paidPath = () => path.join(dir, PAID_REL);

	it("reads the ids an answered question paid for, never a filed ticket's (#8140)", () => {
		const buildPaid = (source: string, why: string, over: object = {}) =>
			JSON.stringify({ source, why, session: "s", at: "t", ...over });
		fs.mkdirSync(path.dirname(paidPath()), { recursive: true });
		fs.writeFileSync(
			paidPath(),
			[
				buildPaid("ask a", "R1-1, R1-2", { check: "round" }),
				buildPaid("acme/widgets#7", "R2-1", { check: "github" }),
				buildPaid("ask b", "his words restate R3"),
				buildPaid("filed acme/widgets#4", "R4-1"),
			].join("\n"),
		);
		expect([...readAnsweredIds(dir)]).toEqual(["R1-1", "R1-2", "R2-1"]);
	});

	it("throws where the ledger cannot be read, rather than finding no answer", () => {
		fs.mkdirSync(paidPath(), { recursive: true });
		expect(() => readAnsweredIds(dir)).toThrow(`${PAID_REL} could not be read`);
	});

	it("times each id by its earliest payment", () => {
		const buildRow = (why: string, at: string) =>
			JSON.stringify({ source: `ask ${at}`, why, session: "s", at });
		fs.mkdirSync(path.dirname(paidPath()), { recursive: true });
		fs.writeFileSync(
			paidPath(),
			[
				buildRow("R1-1", "2026-12-02T10:00:00Z"),
				buildRow("R1-1, R1-2", "2026-12-02T09:00:00Z"),
			].join("\n"),
		);
		expect([...readRecordedAt(dir)]).toEqual([
			["R1-1", "2026-12-02T09:00:00Z"],
			["R1-2", "2026-12-02T09:00:00Z"],
		]);
	});
});
