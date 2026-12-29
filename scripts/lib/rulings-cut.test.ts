// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { loadRegister } from "./rulings.mts";
import { runScriptStage } from "./rulings-cut-run.mts";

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

describe("the cut-rulings-register command", () => {
	const Register = ".claude/rulings/register.jsonl";
	const Held = [
		{ id: "R1-1", ...LIVE, status: "superseded", supersededBy: "R2-1" },
		{ id: "R2-1", ...LIVE, statement: "Cap the retries at five." },
	]
		.map((r) => `${JSON.stringify(r)}\n`)
		.join("");

	const run = (command: string, cwd: string) =>
		keptSpawn("boundary").spawnSync(
			process.execPath,
			[path.join(__dirname, "..", "cut-rulings-register.mts"), command],
			{
				cwd,
				encoding: "utf8",
				env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
			},
		);

	it("removes a superseded entry from a linked work tree's register, not the main checkout's", () => {
		write(Register, Held);
		commitAll("seed");
		const linked = path.join(hooks, "linked");
		git("worktree", "add", "-q", "--detach", linked);

		expect(run("script", linked).status).toBe(0);

		const written = fs.readFileSync(path.join(linked, Register), "utf8");
		expect(written).not.toContain('"id":"R1-1"');
		expect(written).toContain('"id":"R2-1"');
		expect(read(Register)).toBe(Held);
	});

	it("refuses a command it does not offer", () => {
		const r = run("apply", dir);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unknown command: apply");
	});

	it("exits 2 naming the fault where the register cannot be read", () => {
		fs.mkdirSync(path.join(dir, Register), { recursive: true });
		const r = run("script", dir);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("cut-rulings-register: EISDIR");
	});
});
