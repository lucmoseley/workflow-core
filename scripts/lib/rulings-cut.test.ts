// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { loadRegister } from "./rulings.mts";
import { scriptStage } from "./rulings-cut.mts";
import {
	agreement,
	resolvePairs,
	sourceRef,
	sourceRound,
	validationPasses,
} from "./rulings-cut-judge.mts";
import { applyCut, runScriptStage } from "./rulings-cut-run.mts";

const FIXTURE = fs.readFileSync(
	path.join(__dirname, "..", "fixtures", "rulings-cut", "register.jsonl"),
	"utf8",
);

const KEYS = fs.readFileSync(
	path.join(__dirname, "..", "fixtures", "rulings-cut", "keys.json"),
	"utf8",
);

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
						reason: "no house decision",
					},
				],
				[
					"R10-1",
					{
						id: "R10-1",
						keep: true,
						pick: "deliberate",
						reason: "he chose against advice",
					},
				],
			]),
			resolved,
		);
		expect(entry("R9-1")).toBeUndefined();
		expect(entry("R7-1")).toBeUndefined();
		expect(entry("R10-1")?.pick).toBe("deliberate");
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
	const removals = ["R1-1", "R2-1", "R3-1"];
	const keeps = ["R4-1", "R5-1"];

	it("counts a sampled entry the reader never judged apart, and fails on it", () => {
		const a = agreement(
			removals,
			keeps,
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

	it("fails past two removals coming back as keeps, or on a load-bearing removal", () => {
		const judged = (keepIds: string[]) =>
			agreement(
				removals,
				keeps,
				new Map([
					...removals.map((id): [string, boolean] => [
						id,
						keepIds.includes(id),
					]),
					...keeps.map((id): [string, boolean] => [id, true]),
				]),
			);
		expect(validationPasses(judged(["R1-1", "R2-1"]), [])).toBe(true);
		expect(validationPasses(judged(removals), [])).toBe(false);
		expect(validationPasses(judged([]), ["R1-1"])).toBe(false);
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
