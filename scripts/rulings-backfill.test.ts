// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	backfillPlan,
	buildBatch,
	checkDrafts,
	type DraftRow,
	issueCandidates,
	ledgerInRange,
	readDrafts,
	renderBatch,
	sweepOrder,
	verdictFaults,
} from "./lib/rulings-backfill.mts";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";

const SCRIPT = path.join(__dirname, "rulings-backfill.mts");
const EMPTY = { register: "", keys: "" };

type Row = Record<string, unknown>;
const ruling = (over: Row = {}): Row => {
	const { id: _, status: __, ...rest } = buildEntry("R1", over);
	return rest;
};
const delegated = (over: Row = {}): Row =>
	ruling({
		kind: "delegated",
		class: "evidence",
		wordsKind: undefined,
		governs: ["docs/a.md"],
		...over,
	});
const jsonl = (rows: readonly Row[]) =>
	`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
const rowsOf = (rows: readonly Row[]): DraftRow[] => {
	const r = readDrafts(jsonl(rows));
	expect(r.faults).toEqual([]);
	return r.rows;
};

const buildComment = (url: string, body: string) => ({
	url,
	author: "luc",
	body,
});
const ROUND = "Two questions.\n\n❓ **Q1** Which key?\n(A) one\n(B) two";

describe("issueCandidates", () => {
	it.each([
		{
			name: "a round followed by an answer",
			comments: [buildComment("c1", ROUND), buildComment("c2", "Q1 (A)")],
			want: [{ kind: "round", roundComment: "c1", answers: ["c2"] }],
		},
		{
			name: "a round with no later comment",
			comments: [buildComment("c1", ROUND)],
			want: [],
		},
		{
			name: "answers stop at the next round",
			comments: [
				buildComment("c1", ROUND),
				buildComment("c2", "A"),
				buildComment("c3", ROUND),
				buildComment("c4", "B"),
			],
			want: [
				{ kind: "round", roundComment: "c1", answers: ["c2"] },
				{ kind: "round", roundComment: "c3", answers: ["c4"] },
			],
		},
		{
			name: "a prose ruling phrase",
			comments: [buildComment("c1", "From now on, keep it short.")],
			want: [{ kind: "prose", comment: "c1", phrases: ["from now on"] }],
		},
		{
			name: "plain prose",
			comments: [buildComment("c1", "Looks good.")],
			want: [],
		},
	])("$name", ({ comments, want }) => {
		const got = issueCandidates("acme/w", 5, comments).map((c) => {
			const x = c as Row & { answers?: { url: string }[] };
			return {
				kind: x.kind,
				...(x.kind === "round"
					? {
							roundComment: x.roundComment,
							answers: x.answers?.map((a) => a.url),
						}
					: { comment: x.comment, phrases: x.phrases }),
			};
		});
		expect(got).toEqual(want);
	});
});

describe("the ruling phrases a comment carries", () => {
	const phrasesOf = (body: string) =>
		issueCandidates("acme/widgets", 1, [{ url: "u", author: "f", body }]).map(
			(c) => (c as { phrases: string[] }).phrases,
		);
	it.each([
		["I've decided we ship", [["I've decided"]]],
		["I have decided", [["I've decided"]]],
		["Never mock it; it must run", [["never", "must"]]],
		["always", [["always"]]],
		["mustard", []],
	])("%s", (body, want) => expect(phrasesOf(body)).toEqual(want));
});

describe("sweepOrder", () => {
	const issues = [
		{ number: 1, closedAt: "2026-11-01T01:00:00Z" },
		{ number: 2, closedAt: "2026-11-03T01:00:00Z" },
		{ number: 3, closedAt: "2026-11-02T01:00:00Z" },
		{ number: 4, closedAt: "2026-11-02T05:00:00Z" },
	];
	it.each([
		{ limit: null, numbers: [2, 4, 3, 1], mark: null },
		{ limit: 1, numbers: [2], mark: "2026-11-03" },
		{ limit: 2, numbers: [2, 4, 3], mark: "2026-11-02" },
		{ limit: 9, numbers: [2, 4, 3, 1], mark: null },
	])("limit $limit", ({ limit, numbers, mark }) => {
		const got = sweepOrder(issues, limit);
		expect(got.issues.map((i) => i.number)).toEqual(numbers);
		expect(got.mark).toBe(mark);
	});
});

it("ledgerInRange keeps lines dated in the range", () => {
	const buildLine = (at: string) => ({
		comment: "",
		question: "",
		taken: { option: "", figure: 50 },
		issue: 1,
		repo: "a/b",
		at,
	});
	const lines = ["2026-10-31T23:00:00Z", "2026-11-01T00:00:00Z", "2026-11-09"];
	expect(
		ledgerInRange(lines.map(buildLine), "2026-11-01", "2026-11-05").map(
			(l) => l.at,
		),
	).toEqual(["2026-11-01T00:00:00Z"]);
});

describe("readDrafts and checkDrafts", () => {
	it.each([
		{
			name: "an id",
			row: { ...ruling(), id: "R3" },
			fault: "id is set by the write",
		},
		{
			name: "a new key the draft does not use",
			row: ruling({ newKeys: { voice: ["audio"] } }),
			fault: "new key voice is not among",
		},
		{
			name: "a delegated draft governing nothing",
			row: delegated({ governs: [] }),
			fault: "stays in the ledger alone",
		},
		{
			name: "a delegated draft with newKeys",
			row: delegated({ newKeys: { x: ["y"] } }),
			fault: "carries no unsureClass or newKeys",
		},
	])("refuses $name", ({ row, fault }) => {
		const r = readDrafts(jsonl([row]));
		expect(
			r.faults.some((f) => f.startsWith("line 1: ") && f.includes(fault)),
		).toBe(true);
	});

	it("applies key growth in file order", () => {
		const rows = rowsOf([
			ruling({ keys: ["voice"] }),
			ruling({ keys: ["voice"], newKeys: { voice: ["audio"] } }),
			ruling({ keys: ["voice"] }),
			ruling({ keys: ["voice"], newKeys: { voice: ["sound"] } }),
		]);
		const faults = checkDrafts(EMPTY, rows);
		expect(faults).toEqual([
			"line 1: key voice is not in .claude/rulings/keys.json",
			"line 4: key voice is in .claude/rulings/keys.json already",
		]);
	});

	it("passes a clean file", () => {
		const rows = rowsOf([ruling(), delegated()]);
		expect(checkDrafts(EMPTY, rows)).toEqual([]);
	});
});

describe("why a ruling is put to the founder", () => {
	it.each([
		{ row: ruling(), want: [["spot-check"]] },
		{ row: ruling({ wordsKind: "founder-prose" }), want: [["prose"]] },
		{ row: ruling({ unsureClass: true }), want: [["unsure class"]] },
		{
			row: ruling({ keys: ["k"], newKeys: { k: ["s"] } }),
			want: [["new key"]],
		},
		{
			row: ruling({
				wordsKind: "founder-prose",
				unsureClass: true,
				keys: ["k"],
				newKeys: { k: ["s"] },
			}),
			want: [["prose", "unsure class", "new key"]],
		},
		{ row: delegated(), want: [] },
	])("$want", ({ row, want }) => {
		expect(buildBatch("", rowsOf([row]), 1).items.map((i) => i.why)).toEqual(
			want,
		);
	});
});

describe("drawing the batch", () => {
	const pickBatch = (rows: readonly DraftRow[], seed: number) =>
		buildBatch("", rows, seed).items;

	it("draws the same spot-checks from the same seed", () => {
		const rows = rowsOf(
			Array.from({ length: 50 }, (_, i) => ruling({ statement: `s ${i}` })),
		);
		const a = pickBatch(rows, 7);
		expect(a).toHaveLength(5);
		expect(pickBatch(rows, 7)).toEqual(a);
	});

	const plain = (n: number, key: string) =>
		Array.from({ length: n }, (_, i) =>
			ruling({ statement: `${key} ${i}`, keys: key ? [key] : [] }),
		);

	it.each([
		{ plainCount: 0, spot: 0 },
		{ plainCount: 1, spot: 1 },
		{ plainCount: 10, spot: 1 },
		{ plainCount: 11, spot: 2 },
		{ plainCount: 25, spot: 3 },
	])(
		"spot-checks ceil($plainCount / 10) unflagged rulings",
		({ plainCount, spot }) => {
			const rows = rowsOf([...plain(plainCount, ""), delegated()]);
			const items = pickBatch(rows, 3);
			expect(items.filter((i) => i.why.includes("spot-check"))).toHaveLength(
				spot,
			);
		},
	);

	it("holds every flagged ruling, never a delegated one, grouped by first key with no key last", () => {
		const rows = rowsOf([
			ruling({ statement: "bare", wordsKind: "founder-prose" }),
			ruling({ statement: "v", keys: ["voice"], unsureClass: true }),
			delegated(),
			ruling({
				statement: "c",
				keys: ["cost"],
				newKeys: { cost: ["price"] },
			}),
		]);
		const items = pickBatch(rows, 1);
		expect(items).toEqual([
			{ item: 1, line: 4, why: ["new key"] },
			{ item: 2, line: 2, why: ["unsure class"] },
			{ item: 3, line: 1, why: ["prose"] },
		]);
		const md = renderBatch(rows, items);
		expect(md.indexOf("## cost")).toBeLessThan(md.indexOf("## voice"));
		expect(md.indexOf("## voice")).toBeLessThan(md.indexOf("## no key"));
		expect(md).toContain("1. c\n");
		expect(md).toContain("(new: cost = price)");
		expect(md).toContain("picked: new key");
	});
});

describe("verdictFaults", () => {
	const batch = {
		digest: "",
		seed: 1,
		items: [
			{ item: 1, line: 1, why: ["prose"] },
			{ item: 2, line: 2, why: ["spot-check"] },
		],
	};
	it.each([
		{ errors: [], confirmed: [1], full: false, faults: [] },
		{ errors: [2], confirmed: [], full: true, faults: [] },
		{ errors: [1, 2], confirmed: [], full: true, faults: [] },
		{
			errors: [1],
			confirmed: [],
			full: false,
			faults: ["item 1 is flagged, not a spot-check"],
		},
		{
			errors: [],
			confirmed: [2],
			full: false,
			faults: ["item 2 is a spot-check"],
		},
		{
			errors: [],
			confirmed: [9],
			full: false,
			faults: ["item 9 is not in the batch"],
		},
	])(
		"errors $errors, confirmed $confirmed",
		({ errors, confirmed, full, faults }) => {
			const v = verdictFaults(batch, errors, confirmed);
			expect(v.fullReview).toBe(full);
			expect(v.faults).toHaveLength(faults.length);
			for (const [i, f] of faults.entries()) expect(v.faults[i]).toContain(f);
		},
	);
});

it("backfillPlan confirms unflagged and delegated drafts, and flagged ones only when named", () => {
	const text = jsonl([
		ruling({ wordsKind: "founder-prose", statement: "a" }),
		ruling({ unsureClass: true, statement: "b" }),
		ruling({ statement: "c" }),
		delegated(),
	]);
	const { rows } = readDrafts(text);
	const b = buildBatch(text, rows, 1);
	const confirmedItem = b.items.find((i) => i.line === 2)?.item ?? Number.NaN;
	const plan = backfillPlan(rows, b, [confirmedItem], {
		issues: "complete",
	});
	expect(plan.drafts?.map((d) => d.confirmed)).toEqual([
		false,
		true,
		true,
		true,
	]);
	expect(plan.watermark).toEqual({ issues: "complete" });
});

describe("the CLI", () => {
	const Handler = `const a = argv;
const say = (o) => { out(JSON.stringify(o)); exit(0); };
const ROUND = ${JSON.stringify(ROUND)};
if (a[0] === "issue" && a[1] === "list" && a.join(" ").includes("closed:2000-01-01"))
	say(Array.from({ length: 1000 }, (_, i) => ({ number: i + 1, closedAt: "2026-11-02T10:00:00Z" })));
if (a[0] === "issue" && a[1] === "list" && a.join(" ").includes("closed:2026-12-01"))
	say([{ number: 9, closedAt: "2026-12-02T10:00:00Z" }]);
if (a[0] === "issue" && a[1] === "list") say([{ number: 5, closedAt: "2026-11-02T10:00:00Z" }, { number: 7, closedAt: "2026-11-02T09:00:00Z" }, { number: 6, closedAt: "2026-10-01T10:00:00Z" }]);
if (a[0] === "api" && a[1] === "graphql") {
	const q = a.find((x) => x.startsWith("query=")) ?? "";
	const repository = {};
	if (q.includes("n5: issue(number: 5)")) repository.n5 = { url: "i5", author: { login: "luc" }, body: "From now on.", comments: { pageInfo: { hasNextPage: false }, nodes: [
		{ url: "u1", author: { login: "bot" }, body: ROUND },
		{ url: "u2", author: { login: "luc" }, body: "Q1 (A)" },
		{ url: "u3", author: { login: "luc" }, body: "I've decided: never again." },
	] } };
	if (q.includes("n6: issue(number: 6)")) repository.n6 = { url: "i6", body: "", comments: { pageInfo: { hasNextPage: false }, nodes: [] } };
	if (q.includes("n7: issue(number: 7)")) repository.n7 = { url: "i7", body: "", comments: { pageInfo: { hasNextPage: true }, nodes: [] } };
	say({ data: { repository } });
}
if (a[0] === "api" && a[1] === "repos/acme/widgets/issues/7") say({ html_url: "i7", user: { login: "bot" }, body: "Plain body." });
if (a[0] === "api" && a[1] === "repos/acme/widgets/issues/7/comments") say([[
	{ html_url: "u7", user: { login: "luc" }, body: "From now on, ask first." },
]]);
if (a[0] === "api" && a[1] === "repos/acme/widgets/issues/comments/77") say({ body: "**Delegated decision:** set docs/a.md" });
if (a[0] === "api" && a[1] === "repos/acme/widgets/issues/comments/79") say({ body: "**Delegated decision:** moved with its issue" });
if (a[0] === "api" && a[1] === "repos/acme/code/issues/comments/79") { err("gh: Not Found (HTTP 404)\\n"); exit(1); }
if (a[0] === "api" && a[1] === "repos/acme/widgets/issues/9") { err("gh: Not Found (HTTP 404)\\n"); exit(1); }
err("gh stub: unsupported: " + a.join(" ") + "\\n");
exit(1);
`;
	const serveGh = installGhStubServer(Handler);
	let dir: string;
	let hooks: string;

	beforeEach(() => {
		dir = mkScratchDir("rulings-backfill-");
		hooks = mkScratchDir("rulings-backfill-hooks-");
		initGitRepo(dir, hooks);
		execFileSync("git", ["config", "branch.main.merge", "refs/heads/landing"], {
			cwd: dir,
		});
		fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
		);
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
		fs.rmSync(hooks, { recursive: true, force: true });
	});

	const run = (args: string[]) =>
		keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				...serveGh(dir).env,
				CLAUDE_PROJECT_DIR: dir,
				WFC_PLUGIN_ROOT: path.join(__dirname, ".."),
			},
		});
	const drafts = () => path.join(dir, "drafts.jsonl");
	const register = () =>
		fs.readFileSync(path.join(dir, ".claude/rulings/register.jsonl"), "utf8");

	it("lists round, prose and ledger candidates in the range", () => {
		const markers = path.join(dir, ".claude", "tmp", "markers");
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, "delegated-decisions.jsonl"),
			jsonl([
				{
					comment: "https://github.com/acme/widgets/issues/5#issuecomment-77",
					question: "Which path?",
					taken: { option: "(A) docs/a.md" },
					issue: 5,
					repo: "acme/widgets",
					at: "2026-11-03T01:00:00Z",
				},
				{
					comment: "https://github.com/acme/widgets/issues/5#issuecomment-78",
					question: "Old",
					taken: { option: "(A)" },
					issue: 5,
					repo: "acme/widgets",
					at: "2026-09-03T01:00:00Z",
				},
			]),
		);
		const r = run(["candidates", "--since", "2026-10-15", "--limit", "1"]);
		expect(r.stderr).toContain(
			"--issues-mark 2026-11-02 --ledger-mark 2026-10-15",
		);
		expect(r.status).toBe(0);
		const rows = r.stdout
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(rows).toEqual([
			expect.objectContaining({
				kind: "body",
				issue: 5,
				comment: "i5",
				phrases: ["from now on"],
			}),
			expect.objectContaining({
				kind: "round",
				issue: 5,
				roundComment: "u1",
				answers: [
					expect.objectContaining({ url: "u2" }),
					expect.objectContaining({ url: "u3" }),
				],
			}),
			expect.objectContaining({
				kind: "prose",
				comment: "u3",
				phrases: ["I've decided", "never"],
			}),
			expect.objectContaining({
				kind: "prose",
				issue: 7,
				comment: "u7",
				phrases: ["from now on"],
			}),
			expect.objectContaining({
				source: "ledger",
				question: "Which path?",
				commentBody: "**Delegated decision:** set docs/a.md",
			}),
		]);
	});

	const writeLedger = (rows: Row[]) => {
		const markers = path.join(dir, ".claude", "tmp", "markers");
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, "delegated-decisions.jsonl"),
			jsonl(rows),
		);
	};
	const buildTransferred = (id: number) => ({
		comment: `https://github.com/acme/code/issues/4#issuecomment-${id}`,
		question: "Transferred",
		taken: { option: "(A)" },
		issue: 4,
		repo: "acme/code",
		at: "2026-11-04T01:00:00Z",
	});

	it("reads a transferred issue's ledger comment from the tracker (#7738) — paired with 'lists round, prose and ledger candidates in the range'", () => {
		writeLedger([buildTransferred(79)]);
		const r = run(["candidates", "--since", "2026-10-15"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			'"commentBody":"**Delegated decision:** moved with its issue"',
		);
	});

	it("names both repos' errors when a ledger comment reads under neither", () => {
		writeLedger([buildTransferred(80)]);
		const r = run(["candidates", "--since", "2026-10-15"]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"was not read under acme/code (gh stub: unsupported",
		);
		expect(r.stderr).toContain(") or acme/widgets (gh stub: unsupported");
	});

	it("names an issue it could not read and offers no issues mark", () => {
		const r = run(["candidates", "--since", "2026-12-01"]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("Issues #9 were not read, so no --issues-mark");
		expect(r.stderr).not.toContain("--issues-mark 2026");
	});

	it("offers no watermark for a range that ends before today", () => {
		const r = run([
			"candidates",
			"--since",
			"2026-10-15",
			"--until",
			"2026-11-30",
		]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("moves no watermark");
		expect(r.stderr).not.toContain("--issues-mark 2026");
	});

	it("refuses a range whose closed issues reach search's result cap", () => {
		const r = run(["candidates", "--since", "2000-01-01"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("1000-result cap");
		expect(r.stderr).toContain("--until set to that date");
		expect(r.stdout).toBe("");
	});

	it("check reports each faulty row by line", () => {
		fs.writeFileSync(drafts(), jsonl([ruling(), ruling({ keys: ["nope"] })]));
		const r = run(["check", drafts()]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("line 2: key nope is not in");
	});

	const Drafts = [
		ruling({ statement: "flagged", wordsKind: "founder-prose" }),
		...Array.from({ length: 12 }, (_, i) =>
			ruling({ statement: `plain ${i}` }),
		),
		delegated({ statement: "deleg" }),
	];
	const spotItem = () => {
		const b = JSON.parse(fs.readFileSync(`${drafts()}.batch.json`, "utf8")) as {
			items: { item: number; why: string[] }[];
		};
		return b.items.find((i) => i.why.includes("spot-check"))?.item;
	};

	it("sends the batch to full review on a spot-check error, writing nothing", () => {
		fs.writeFileSync(drafts(), jsonl(Drafts));
		const b = run(["batch", drafts(), "--seed", "4"]);
		expect(b.status).toBe(0);
		expect(b.stdout).toContain("seed 4");
		expect(b.stdout).toContain("picked: prose");
		const r = run([
			"apply",
			drafts(),
			"--issue",
			"7",
			"--issues-mark",
			"complete",
			"--spot-check-errors",
			String(spotItem()),
		]);
		expect(r.status).toBe(1);
		expect(r.stdout).toContain("# Back-fill full review");
		expect(r.stdout).toContain("plain 11");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("writes and commits every draft with the watermark when the batch passes", () => {
		writeRegister(dir, [buildEntry("R1")]);
		fs.writeFileSync(drafts(), jsonl(Drafts));
		expect(run(["batch", drafts(), "--seed", "4"]).status).toBe(0);
		const r = run([
			"apply",
			drafts(),
			"--issue",
			"7",
			"--issues-mark",
			"complete",
			"--ledger-mark",
			"2026-10-15",
		]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		const lines = register()
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(lines).toHaveLength(16);
		expect(lines[1]).toMatchObject({ id: "R7-1", confirmed: false });
		expect(lines[2]).toMatchObject({ id: "R7-2", confirmed: true });
		expect(lines[14]).toMatchObject({ id: "R7-14", kind: "delegated" });
		expect(lines[15]).toEqual({
			watermark: { issues: "complete", ledger: "2026-10-15" },
		});
		expect(
			execFileSync("git", ["log", "-1", "--format=%s"], {
				cwd: dir,
				encoding: "utf8",
			}).trim(),
		).toBe("Back-fill the rulings register: 14 entries (#7)");
		expect(fs.existsSync(`${drafts()}.batch.json`)).toBe(false);
	});

	it("refuses apply in a cut-over main checkout, writing nothing (#7865 (the register written where its commit is refused))", () => {
		fs.writeFileSync(drafts(), jsonl(Drafts));
		expect(run(["batch", drafts(), "--seed", "4"]).status).toBe(0);
		execFileSync("git", ["config", "--unset", "branch.main.merge"], {
			cwd: dir,
		});
		const r = run([
			"apply",
			drafts(),
			"--issue",
			"7",
			"--issues-mark",
			"complete",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("which takes no commits");
		expect(r.stderr).toContain("session-checkout.js cut");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
		expect(fs.existsSync(`${drafts()}.batch.json`)).toBe(true);
	});

	it("refuses apply without the sweep's ticket for the commit to cite", () => {
		const r = run(["apply", drafts(), "--issues-mark", "complete"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--issue <n> names the sweep's ticket");
	});

	it("refuses apply when the drafts changed since the batch", () => {
		fs.writeFileSync(drafts(), jsonl(Drafts));
		run(["batch", drafts(), "--seed", "4"]);
		fs.writeFileSync(drafts(), jsonl(Drafts.slice(1)));
		const r = run([
			"apply",
			drafts(),
			"--issue",
			"7",
			"--issues-mark",
			"complete",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the drafts changed since the batch");
	});
});
