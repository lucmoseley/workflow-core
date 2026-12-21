// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { noop } from "./noop.js";
import { loadRegister } from "./rulings.mts";
import { scriptStage } from "./rulings-cut.mts";
import {
	agreement,
	cohenKappa,
	type EvidenceOrder,
	JUDGE_PROMPT,
	KAPPA_FLOOR,
	parseVerdicts,
	READER_PROMPT,
	resolvePairs,
	shardEntries,
	sourceRef,
	sourceRound,
	type Verdict,
	validationPasses,
} from "./rulings-cut-judge.mts";
import {
	asReaderRow,
	asTie,
	type CallPorts,
	cloudflareSend,
	fileMeter,
	gateReadings,
	guardedCall,
	READER_MODEL,
	readerLabels,
	settleVerdicts,
	TIE_MODEL,
} from "./rulings-cut-reader.mts";
import { applyCut, runScriptStage } from "./rulings-cut-run.mts";

const FIXTURE = fs.readFileSync(
	path.join(__dirname, "..", "fixtures", "rulings-cut", "register.jsonl"),
	"utf8",
);

const KEYS = fs.readFileSync(
	path.join(__dirname, "..", "fixtures", "rulings-cut", "keys.json"),
	"utf8",
);

const LIVE = {
	statement: "Cap the retries at three.",
	wordsKind: "founder-words",
	source: "workflow-core-tracker#1 Q1",
	date: "2026-12-01",
	governs: [],
	keys: [],
};

let dir: string;
let hooks: string;

beforeEach(() => {
	dir = mkScratchDir("rulings-cut-");
	hooks = mkScratchDir("rulings-cut-hooks-");
	initGitRepo(dir, hooks);
});
afterEach(() => {
	for (const d of [dir, hooks]) fs.rmSync(d, { recursive: true, force: true });
});

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" });
const write = (rel: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), text);
};
const read = (rel: string) => fs.readFileSync(path.join(dir, rel), "utf8");
const commitAll = (message: string) => {
	git("add", "-A");
	git("commit", "-qm", message);
};
const entries = () =>
	read(".claude/rulings/register.jsonl")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as Record<string, unknown>);
const entry = (id: string) => entries().find((e) => e.id === id);

function seed(): void {
	write(".claude/rulings/register.jsonl", FIXTURE);
	write(".claude/rulings/keys.json", KEYS);
	write("scripts/land.js", "land();\n");
	write(
		"docs/old-name.md",
		"# Guide\n\n## Testing, landing and release\n\nRun them.\n",
	);
	write("docs/guide.md", "# Guide\n\n## Links\n\nA back link.\n");
	commitAll("seed");
	git("mv", "docs/old-name.md", "docs/new-name.md");
	commitAll("rename");
}

describe("the cut's script stage", () => {
	it("removes delegated and retired entries, keeps his own in force, and merges an exact twin", () => {
		seed();
		runScriptStage(dir);
		expect(entries().map((e) => e.id ?? "watermark")).toEqual([
			"R4-1",
			"R6-1",
			"R7-1",
			"R9-1",
			"R10-1",
			"R12-1",
			"watermark",
		]);
	});

	it("names each removed chain in its live successor's supersedes", () => {
		seed();
		runScriptStage(dir);
		expect(entry("R4-1")?.supersedes).toEqual(["R2-1", "R3-1"]);
		expect(entry("R6-1")?.supersedes).toEqual(["R5-1"]);
	});

	it("merges a twin's governed paths and keys into the entry it duplicates", () => {
		seed();
		runScriptStage(dir);
		expect(entry("R7-1")?.governs).toContain("scripts/land.js");
		expect(entry("R7-1")?.keys).toEqual(["tests", "landing"]);
	});

	it("writes a register the new parser reads with no fault", () => {
		seed();
		runScriptStage(dir);
		const reg = loadRegister(dir);
		expect(reg.faults).toEqual([]);
		expect(read(".claude/rulings/register.jsonl")).toContain(
			'{"watermark":{"issues":"2026-10-12"}}',
		);
	});

	it("hands the judge exactly the accepted-option entries left in force", () => {
		expect(scriptStage(FIXTURE).judge).toEqual(["R9-1", "R10-1"]);
	});

	it("rejoins a comma-split heading and follows its file's rename", () => {
		seed();
		const said = runScriptStage(dir);
		expect(entry("R7-1")?.governs).toEqual([
			"docs/new-name.md#Testing, landing and release",
			"scripts/land.js",
		]);
		expect(said.join("\n")).toContain("R7-1: governs repaired");
	});

	it("deletes an in-force entry a kept entry supersedes, re-pointing its citations to the superseder", () => {
		write(
			".claude/rulings/register.jsonl",
			[
				{ ...LIVE, id: "R1-1" },
				{ ...LIVE, id: "R2-1", supersedes: ["R1-1"] },
			]
				.map((r) => JSON.stringify(r))
				.join("\n"),
		);
		write("docs/guide.md", "Cap it (R1-1).\n");
		commitAll("seed");
		runScriptStage(dir);
		expect(entries().map((e) => e.id)).toEqual(["R2-1"]);
		expect(read("docs/guide.md")).toBe("Cap it (R2-1).\n");
	});

	it("keeps a bracketed path after a heading as its own governs element", () => {
		write("docs/guide.md", "# Guide\n\n## Links\n");
		write("app/[place]/page.tsx", "page();\n");
		write(
			".claude/rulings/register.jsonl",
			JSON.stringify({
				...LIVE,
				id: "R1-1",
				governs: ["docs/guide.md#Links", "app/[place]/page.tsx"],
			}),
		);
		commitAll("seed");
		runScriptStage(dir);
		expect(entry("R1-1")?.governs).toEqual([
			"docs/guide.md#Links",
			"app/[place]/page.tsx",
		]);
	});

	it("keeps a tracked file with no dot or slash after a heading as its own governs element", () => {
		write("docs/guide.md", "# Guide\n\n## Rules\n");
		write("LICENSE", "MIT\n");
		write(
			".claude/rulings/register.jsonl",
			JSON.stringify({
				...LIVE,
				id: "R1-1",
				governs: ["docs/guide.md#Rules", "LICENSE"],
			}),
		);
		commitAll("seed");
		runScriptStage(dir);
		expect(entry("R1-1")?.governs).toEqual(["docs/guide.md#Rules", "LICENSE"]);
	});

	it("re-points a governed path reached through a tracked symlink at the file it names", () => {
		write(".agents/skills/land/SKILL.md", "# Land\n");
		fs.mkdirSync(path.join(dir, ".claude/skills"), { recursive: true });
		fs.symlinkSync(
			"../../.agents/skills/land",
			path.join(dir, ".claude/skills/land"),
		);
		write(
			".claude/rulings/register.jsonl",
			JSON.stringify({
				...LIVE,
				id: "R1-1",
				governs: [".claude/skills/land/SKILL.md"],
			}),
		);
		commitAll("seed");
		runScriptStage(dir);
		expect(entry("R1-1")?.governs).toEqual([".agents/skills/land/SKILL.md"]);
	});

	it("says so and writes nothing where the tree holds no register", () => {
		expect(runScriptStage(dir)).toEqual([
			"No rulings register here: nothing to cut.",
		]);
		expect(fs.existsSync(path.join(dir, ".claude/rulings"))).toBe(false);
	});
});

describe("the cut's citation rewrite", () => {
	it("re-points a removed id to its kept successor and drops one with none from a list", () => {
		seed();
		write(
			"docs/notes.md",
			"Back links follow R2-1.\nSee the rules (R1-1, R6-1).\n",
		);
		commitAll("notes");
		runScriptStage(dir);
		expect(read("docs/notes.md")).toBe(
			"Back links follow R4-1.\nSee the rules (R6-1).\n",
		);
	});

	it("leaves a bare R<n> row label alone, reading only R<n>-<k> as a citation", () => {
		seed();
		write("docs/table.md", "| R1 | first row |\n| R2 | second row |\n");
		commitAll("table");
		runScriptStage(dir);
		expect(read("docs/table.md")).toBe(
			"| R1 | first row |\n| R2 | second row |\n",
		);
	});

	it("drops a removed id's JSON array element and the comma it leaves", () => {
		seed();
		write(
			"docs/data.json",
			'{\n\t"rulings": [\n\t\t"R6-1",\n\t\t"R1-1"\n\t]\n}\n',
		);
		commitAll("data");
		runScriptStage(dir);
		expect(JSON.parse(read("docs/data.json"))).toEqual({ rulings: ["R6-1"] });
	});

	it("reports a removed id cited in prose with no successor, and leaves the line", () => {
		seed();
		write("docs/prose.md", "This follows R11-1 closely.\n");
		commitAll("prose");
		const said = runScriptStage(dir);
		expect(said).toContain(
			"docs/prose.md:1: R11-1 is removed and cited in prose: delete or re-point it by hand",
		);
		expect(read("docs/prose.md")).toBe("This follows R11-1 closely.\n");
	});

	it("leaves a ruling anchor alone, and names a test's citation for a hand fix", () => {
		seed();
		const anchored = `limit = 3 // ${["ruling", "R1-1"].join(":")}\n`;
		write("scripts/limit.js", anchored);
		write("scripts/limit.test.ts", "it('caps at 3 (R1-1)')\n");
		commitAll("anchored");
		const said = runScriptStage(dir);
		expect(read("scripts/limit.js")).toBe(anchored);
		expect(read("scripts/limit.test.ts")).toBe("it('caps at 3 (R1-1)')\n");
		expect(said).toContain(
			"scripts/limit.test.ts:1: R1-1 is removed and cited in a test: delete or re-point it by hand",
		);
	});
});

describe("the cut's judge outcome", () => {
	it("deletes a judged removal, sets the pick on a kept entry, and deletes an overturned earlier entry", () => {
		seed();
		runScriptStage(dir);
		write("docs/notes.md", "Run them on landing (R7-1).\n");
		commitAll("cut");
		const resolved = resolvePairs(entries(), [
			{ a: "R7-1", b: "R12-1", reason: "they clash" },
		]);
		applyCut(
			dir,
			new Map([
				[
					"R9-1",
					{
						id: "R9-1",
						keep: false,
						pick: "recommended",
						point: "",
						reason: "no house decision",
					},
				],
				[
					"R10-1",
					{
						id: "R10-1",
						keep: true,
						pick: "deliberate",
						point: "Landing waits for the full suite.",
						reason: "he chose against advice",
					},
				],
			]),
			resolved,
		);
		expect(entry("R9-1")).toBeUndefined();
		expect(entry("R7-1")).toBeUndefined();
		expect(entry("R10-1")?.pick).toBe("deliberate");
		expect(entry("R10-1")?.statement).toBe("Landing waits for the full suite.");
		expect(entry("R12-1")?.supersedes).toEqual(["R7-1"]);
		expect(read("docs/notes.md")).toBe("Run them on landing (R12-1).\n");
		expect(loadRegister(dir).faults).toEqual([]);
	});

	it("owes the founder a pair where a recommended yes contradicts an earlier fully binding entry", () => {
		const resolved = resolvePairs(
			[
				{ id: "R4-1", date: "2026-10-04", wordsKind: "founder-words" },
				{
					id: "R9-1",
					date: "2026-10-09",
					wordsKind: "accepted-option",
					pick: "recommended",
				},
			],
			[{ a: "R4-1", b: "R9-1", reason: "they clash" }],
		);
		expect(resolved).toEqual({
			overturned: [],
			founder: [{ earlier: "R4-1", later: "R9-1", reason: "they clash" }],
		});
	});

	it("owes the founder no pair whose entry a later one already overturns", () => {
		const resolved = resolvePairs(
			[
				{ id: "R4-1", date: "2026-10-04", wordsKind: "founder-words" },
				{
					id: "R9-1",
					date: "2026-10-09",
					wordsKind: "accepted-option",
					pick: "recommended",
				},
				{ id: "R12-1", date: "2026-10-12", wordsKind: "founder-prose" },
			],
			[
				{ a: "R4-1", b: "R9-1", reason: "they clash" },
				{ a: "R9-1", b: "R12-1", reason: "R12-1 replaces it" },
			],
		);
		expect(resolved).toEqual({
			overturned: [
				{ earlier: "R9-1", later: "R12-1", reason: "R12-1 replaces it" },
			],
			founder: [],
		});
	});
});

describe("the cut's validation verdict", () => {
	const ids = (prefix: string, n: number) =>
		Array.from({ length: n }, (_, i) => `R${prefix}${i}-1`);
	const removals = ids("1", 100);
	const keeps = ids("2", 100);
	const judged = (backKeep: number, backRemove: number) =>
		agreement(
			removals,
			keeps,
			new Map([
				...removals.map((id, i): [string, boolean] => [id, i < backKeep]),
				...keeps.map((id, i): [string, boolean] => [id, i >= backRemove]),
			]),
		);

	it("counts a sampled entry the reader never judged apart, and fails on it", () => {
		const a = agreement(
			["R1-1", "R2-1", "R3-1"],
			["R4-1", "R5-1"],
			new Map([
				["R1-1", false],
				["R2-1", false],
				["R3-1", false],
				["R4-1", true],
			]),
		);
		expect(a.keeps).toMatchObject({ agreed: 1, unjudged: ["R5-1"] });
		expect(validationPasses(a, [])).toBe(false);
	});

	it("passes where kappa's 95% low end reaches the floor, and fails just under it", () => {
		const above = judged(2, 22);
		const below = judged(2, 23);
		expect(above.kappa.low).toBeGreaterThanOrEqual(KAPPA_FLOOR);
		expect(below.kappa.low).toBeLessThan(KAPPA_FLOOR);
		expect(validationPasses(above, [])).toBe(true);
		expect(validationPasses(below, [])).toBe(false);
	});

	it("fails past four removals coming back as keeps, or on a load-bearing removal", () => {
		expect(validationPasses(judged(4, 0), [])).toBe(true);
		expect(validationPasses(judged(5, 0), [])).toBe(false);
		expect(validationPasses(judged(0, 0), ["R10-1"])).toBe(false);
	});

	it("holds the removal tolerance at 2 of 50 when fewer than 100 removals were sampled (#8275)", () => {
		const few = removals.slice(0, 85);
		const back = (n: number) =>
			agreement(
				few,
				keeps,
				new Map([
					...few.map((id, i): [string, boolean] => [id, i < n]),
					...keeps.map((id): [string, boolean] => [id, true]),
				]),
			);
		expect(validationPasses(back(3), [])).toBe(true);
		expect(validationPasses(back(4), [])).toBe(false);
	});

	it("gives Fleiss, Cohen and Everitt's interval", () => {
		const pairs = [
			...Array.from({ length: 90 }, (): [boolean, boolean] => [true, true]),
			...Array.from({ length: 10 }, (): [boolean, boolean] => [true, false]),
			...Array.from({ length: 10 }, (): [boolean, boolean] => [false, true]),
			...Array.from({ length: 90 }, (): [boolean, boolean] => [false, false]),
		];
		const k = cohenKappa(pairs);
		expect(k.kappa).toBeCloseTo(0.8, 10);
		expect(k.low).toBeCloseTo(0.8 - 1.959_964 * Math.sqrt(0.0018), 6);
	});
});

type Label =
	Parameters<typeof settleVerdicts>[1] extends ReadonlyMap<string, infer L>
		? L
		: never;

describe("the re-judge's two readers (#8275)", () => {
	it("states one bar and one keep test to judge and reader, with no doubt clause", () => {
		const keepTest = JUDGE_PROMPT.split("\n").find((l) =>
			l.startsWith("- keep:"),
		);
		expect(keepTest).toBeDefined();
		for (const prompt of [JUDGE_PROMPT, READER_PROMPT]) {
			expect(prompt).toContain(keepTest);
			expect(prompt).toContain("takes a point on a trade-off the round states");
			expect(prompt).not.toMatch(/doubt/i);
		}
	});

	const ports = (
		sweep: CallPorts["sweep"],
		spent = 0,
	): CallPorts & { sent: string[] } => {
		const sent: string[] = [];
		return {
			sent,
			sweep,
			send: async (_model, prompt) => {
				sent.push(prompt);
				return { ok: true, output: { verdicts: [] }, neurons: 1 };
			},
			meter: { spent: () => spent, add: noop },
		};
	};

	it("sends nothing where gitleaks finds a secret or cannot sweep, and retries only the unswept", async () => {
		for (const [refusal, blocked] of [
			["finding", "gitleaks"],
			["unswept", "failed"],
		] as const) {
			const p = ports(() => refusal);
			const r = await guardedCall(p, "@cf/openai/gpt-oss-120b", "text", {});
			expect(r).toMatchObject({ sent: false, blocked });
			expect(p.sent).toEqual([]);
		}
		const clean = ports(() => null);
		await guardedCall(clean, "@cf/openai/gpt-oss-120b", "text", {});
		expect(clean.sent).toEqual(["text"]);
	});

	it("sends nothing once the call would pass today's free allocation", async () => {
		const p = ports(() => null, 9400);
		const r = await guardedCall(p, "@cf/openai/gpt-oss-120b", "text", {});
		expect(r).toMatchObject({ sent: false, blocked: "budget" });
		expect(p.sent).toEqual([]);
	});

	it("stops and fills today's meter once Cloudflare reports the allocation spent (#8275)", async () => {
		let spent = 4800;
		const p: CallPorts = {
			sweep: () => null,
			send: async () => ({
				ok: false,
				why: "HTTP 429",
				spent: false,
				exhausted: true,
			}),
			meter: {
				spent: () => spent,
				add: (n) => {
					spent += n;
				},
			},
		};
		const r = await guardedCall(p, "@cf/openai/gpt-oss-120b", "text", {});
		expect(r).toMatchObject({ sent: false, blocked: "budget" });
		expect(spent).toBe(10_000);
	});

	const env = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "tok" };
	const reply = (status: number, body: object) => async () =>
		new Response(JSON.stringify(body), { status });

	it("reads a Workers AI reply's content and neurons, and meters a timeout or server error but not a refusal", async () => {
		const ok = cloudflareSend(
			env,
			reply(200, {
				result: {
					choices: [{ message: { content: '{"verdicts":[]}' } }],
					usage: { neurons: 12.5 },
				},
			}),
		);
		expect(await ok("m", "p", {})).toEqual({
			ok: true,
			output: { verdicts: [] },
			neurons: 12.5,
		});
		const server = cloudflareSend(env, reply(503, { errors: [] }));
		expect(await server("m", "p", {})).toMatchObject({
			ok: false,
			spent: true,
		});
		const refused = cloudflareSend(env, reply(400, { errors: [] }));
		expect(await refused("m", "p", {})).toMatchObject({
			ok: false,
			spent: false,
			exhausted: false,
		});
		const exhausted = cloudflareSend(
			env,
			reply(429, { errors: [{ code: 4006, message: "daily allocation" }] }),
		);
		expect(await exhausted("m", "p", {})).toMatchObject({
			ok: false,
			spent: false,
			exhausted: true,
		});
		const timeout = cloudflareSend(env, async () => {
			throw new Error("aborted");
		});
		expect(await timeout("m", "p", {})).toMatchObject({
			ok: false,
			spent: true,
		});
	});

	it("asks the reader model to answer without thinking, and the tie model as it is", async () => {
		const bodies: unknown[] = [];
		const send = cloudflareSend(env, async (_url, init) => {
			bodies.push(JSON.parse(String(init?.body)));
			return new Response("{}", { status: 200 });
		});
		await send(READER_MODEL, "p", {});
		await send(TIE_MODEL, "p", {});
		expect(bodies[0]).toMatchObject({
			chat_template_kwargs: { enable_thinking: false },
		});
		expect(bodies[1]).not.toHaveProperty("chat_template_kwargs");
	});

	it("counts a reading only where both evidence orders agree", () => {
		const buildRow = (order: EvidenceOrder, keep: boolean) => ({
			id: "R1-1",
			order,
			keep,
			reason: order,
		});
		expect(
			readerLabels([
				buildRow("statement-first", true),
				buildRow("round-first", true),
			]).get("R1-1"),
		).toMatchObject({ kind: "stable", keep: true });
		expect(
			readerLabels([
				buildRow("statement-first", true),
				buildRow("round-first", false),
			]).get("R1-1"),
		).toMatchObject({ kind: "unstable" });
		expect(
			readerLabels([buildRow("statement-first", true)]).get("R1-1"),
		).toEqual({
			kind: "pending",
		});
	});

	it("settles a split by the third reading with its point, keeps an undecided one as disputed, and lets the judge stand on a Claude-only entry", () => {
		const v = (id: string, keep: boolean): [string, Verdict] => [
			id,
			{
				id,
				keep,
				pick: "recommended",
				point: keep ? "a point" : "",
				reason: "j",
			},
		];
		const buildStable = (keep: boolean) => ({
			kind: "stable" as const,
			keep,
			reason: "r",
		});
		const s = settleVerdicts(
			new Map([
				v("R1-1", true),
				v("R2-1", false),
				v("R3-1", false),
				v("R4-1", false),
				v("R5-1", true),
				v("R6-1", false),
			]),
			new Map<string, Label>([
				["R1-1", buildStable(true)],
				["R2-1", buildStable(true)],
				["R3-1", buildStable(true)],
				["R4-1", { kind: "claude-only" as const, why: "gitleaks: finding" }],
				["R6-1", buildStable(true)],
				[
					"R5-1",
					{
						kind: "unstable" as const,
						sides: [
							{ keep: true, reason: "a" },
							{ keep: false, reason: "b" },
						],
					},
				],
			]),
			new Map([
				["R2-1", { decision: "keep" as const, point: "He took speed." }],
				["R3-1", { decision: "undecided" as const, point: "" }],
				["R5-1", { decision: "remove" as const, point: "" }],
				["R6-1", { decision: "claude-only" as const, point: "" }],
			]),
		);
		expect(s.pending).toEqual([]);
		expect(s.splits).toEqual(["R2-1", "R3-1", "R5-1", "R6-1"]);
		expect(s.disputed).toEqual(["R3-1"]);
		expect(s.claudeOnly).toEqual(["R4-1", "R6-1"]);
		expect([...s.verdicts].map(([id, x]) => [id, x.keep, x.point])).toEqual([
			["R1-1", true, "a point"],
			["R2-1", true, "He took speed."],
			["R3-1", true, ""],
			["R4-1", false, ""],
			["R5-1", false, ""],
			["R6-1", false, ""],
		]);
	});
});

describe("the judge's source round (#8218)", () => {
	const url = (issue: number, id: number) =>
		`https://github.com/o/t/issues/${issue}#issuecomment-${id}`;
	const roundOf = (issue: number, bodies: string[], source: string) => {
		const ref = sourceRef(source, "o");
		if (!ref) throw new Error(`no ref in ${source}`);
		return sourceRound(
			{
				body: "Issue body.",
				comments: bodies.map((body, i) => ({
					body,
					html_url: url(issue, i + 1),
				})),
			},
			ref,
		);
	};

	it("carries a founder ruling that follows any number of agent comments", () => {
		const text = roundOf(
			4283,
			[
				"## Question\n\nShould a test file's CI time ever fail CI?",
				"❓ **Q1** Should a test file's CI time ever fail CI?\n(A) Never.\n(B) A per-file limit.",
				"**Delegated decision:** split the shared fixes out now.",
				"Triage: split.",
				"Parked on the per-file CI limit question above.",
				"**Ruling (founder, 4 Nov):** Q1 (B) accepted. He asked whether 150 s is too loose.",
			],
			`t#4283 Q1 (B), ${url(4283, 6)}`,
		);
		expect(text).toContain("(B) A per-file limit.");
		expect(text).toContain("whether 150 s is too loose");
	});

	it("ends the round after a founder answer that opens the next question", () => {
		const text = roundOf(
			8133,
			[
				"**Delegated decision:** an earlier choice.",
				"## Round 1\n\n❓ **Q1** - **Which catches to add?**\n(A) At filing.",
				"## Luc's words, answering round 1\n\n> I'm leaning towards accepting your recommendation.\n\n❓ **Q2** - **How hard an accepted recommendation binds**",
				"## Resolution\n\nLuc accepted the recommendation on both rounds.",
			],
			`t#8133 Q1 (A), ${url(8133, 2)}`,
		);
		expect(text).toContain("I'm leaning towards accepting");
		expect(text).not.toContain("Luc accepted the recommendation");
	});

	it("reads a re-posted question of the round as part of it, not the next round", () => {
		const text = roundOf(
			8117,
			[
				"## Round 1\n\n❓ **Q1** - **Which rulings earn an entry**\n\n❓ **Q2** - **What reads the register**",
				"## Round 1, Q2 corrected\n\n❓ **Q2** - **What reads the register**",
				"**Delegated decision:** where the rule lives.",
				"**Delegated decision:** what happens to an overturned entry.",
				"**Delegated decision:** how an entry is worded.",
				"## Answer\n\nThe founder accepted both recommendations.",
			],
			`t#8117 Q1 (A), ${url(8117, 1)}`,
		);
		expect(text).toContain("The founder accepted both recommendations.");
	});

	it("shows three replies after a cited answer, not the rest of the thread", () => {
		const text = roundOf(
			2729,
			[
				"❓ **Q1** Does the ruling still hold?",
				"**Q1 answered (A).**",
				"Reply one.",
				"Reply two.",
				"Reply three.",
				"Reply four.",
			],
			`t#2729 Q1 (A), ${url(2729, 2)}`,
		);
		expect(text).toContain("Reply three.");
		expect(text).not.toContain("Reply four.");
	});

	it("says so where no comment before the cited one asks the question", () => {
		const text = roundOf(
			156,
			["## Resolution\n\nAccepted Q1 (A), asked in session."],
			`t#156 Q1 (A), ${url(156, 1)}`,
		);
		expect(text).toMatch(/^Cited comment \(no comment before it/);
	});

	it("shows the issue body where no comment is cited and none asks the question", () => {
		const text = roundOf(
			9,
			["❓ **Q1** An unrelated earlier question?"],
			"t#9 Q5 (B)",
		);
		expect(text).toMatch(/^Issue body:/);
	});

	it("carries the question and its options where the cited comment answers it", () => {
		const text = roundOf(
			1308,
			[
				"**Round 2**\n\n❓ **Q8** - **Glossary terms and decision records**\n(A) An old wording.",
				"**All open questions, one place**\n\n❓ **Q3** - **Which words**\n\n❓ **Q8** - **Should the review be handed the glossary?**\n(A) Glossary only.\n(B) Both.\n\n➡️ (A) only.",
				"**Founder's answers (12 Oct 2026):** Q1 (A) · Q8 (A)\n\n❓ **Q3** - **Which words the new rules use** restated.",
			],
			`t#1308 Q8 (A), ${url(1308, 3)}`,
		);
		expect(text).toContain("Should the review be handed the glossary?");
		expect(text).toContain("➡️ (A) only.");
		expect(text).toContain("Founder's answers");
		expect(text).not.toContain("An old wording.");
	});
});

describe("shardEntries", () => {
	const rows = Array.from({ length: 30 }, (_, i) => ({ id: `R${i}` }));
	const ids = (rs: { id: string }[]) => rs.map((r) => r.id);

	it("splits the entries into whole batches, one shard each", () => {
		const a = ids(shardEntries(rows, new Set(), 0, 2));
		const b = ids(shardEntries(rows, new Set(), 1, 2));
		expect(a).toEqual([...ids(rows.slice(0, 10)), ...ids(rows.slice(20))]);
		expect(b).toEqual(ids(rows.slice(10, 20)));
	});

	it("keeps a shard's entries fixed when a rerun has some done (#8275)", () => {
		const done = new Set(ids(rows.slice(0, 5)));
		expect(ids(shardEntries(rows, done, 1, 2))).toEqual(
			ids(rows.slice(10, 20)),
		);
		expect(ids(shardEntries(rows, done, 0, 2))).toEqual([
			...ids(rows.slice(5, 10)),
			...ids(rows.slice(20)),
		]);
	});
});

describe("fileMeter", () => {
	let meterDir: string;
	beforeEach(() => {
		meterDir = mkScratchDir("neurons-");
	});
	afterEach(() => fs.rmSync(meterDir, { recursive: true, force: true }));

	it("adds to today's file and starts a new one each UTC day", () => {
		let now = new Date("2026-12-20T23:59:00Z");
		const meter = fileMeter(meterDir, () => now);
		expect(meter.spent()).toBe(0);
		meter.add(100);
		meter.add(5);
		expect(fileMeter(meterDir, () => now).spent()).toBe(105);
		now = new Date("2026-12-21T00:01:00Z");
		expect(meter.spent()).toBe(0);
	});
});

describe("reader rows and ties", () => {
	it("parses a reading and a Claude-only row, and refuses a malformed one", () => {
		expect(
			asReaderRow({ id: "R1", order: "round-first", keep: false }),
		).toEqual({ id: "R1", order: "round-first", keep: false, reason: "" });
		expect(asReaderRow({ id: "R1", claudeOnly: "gitleaks" })).toEqual({
			id: "R1",
			claudeOnly: "gitleaks",
		});
		expect(asReaderRow({ id: "R1", order: "sideways", keep: true })).toBe(null);
		expect(asReaderRow({ id: "R1", order: "round-first" })).toBe(null);
	});

	it("parses a tie and refuses an unknown decision", () => {
		expect(asTie({ decision: "keep", point: "p" })).toEqual({
			decision: "keep",
			point: "p",
		});
		expect(asTie({ decision: "remove" })).toEqual({
			decision: "remove",
			point: "",
		});
		expect(asTie({ decision: "maybe" })).toBe(null);
	});

	it("counts stable and unstable readings and leaves Claude-only entries out of pending", () => {
		const buildVerdict = (id: string, keep: boolean): Verdict => ({
			id,
			keep,
			pick: "recommended",
			reason: "",
			point: "",
		});
		const judge = new Map([
			["A", buildVerdict("A", true)],
			["B", buildVerdict("B", true)],
			["C", buildVerdict("C", false)],
			["D", buildVerdict("D", false)],
		]);
		const labels = readerLabels([
			{ id: "A", order: "statement-first", keep: false, reason: "" },
			{ id: "A", order: "round-first", keep: false, reason: "" },
			{ id: "B", order: "statement-first", keep: true, reason: "" },
			{ id: "B", order: "round-first", keep: false, reason: "" },
			{ id: "C", claudeOnly: "gitleaks" },
		]);
		const { reader, pending } = gateReadings(judge, labels);
		expect([...reader]).toEqual([
			["A", false],
			["B", false],
		]);
		expect(pending).toEqual(["D"]);
	});
});

describe("parseVerdicts", () => {
	it("leaves a verdict with no boolean keep missing, so a rerun retries it (#8275)", () => {
		const { verdicts, missing } = parseVerdicts(
			{
				verdicts: [
					{ id: "A", keep: "false", reason: "" },
					{ id: "B", reason: "" },
					{ id: "C", keep: false, reason: "" },
				],
			},
			["A", "B", "C"],
		);
		expect(verdicts.map((v) => [v.id, v.keep])).toEqual([["C", false]]);
		expect(missing).toEqual(["A", "B"]);
	});
});
