// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inferCommands } from "./lib/infer-commands.js";
import { coreCall } from "./lib/precommit-gate-testkit.ts";

import {
	BADLY_FORMATTED,
	CHECK_STAGED,
	fixture,
	ROOT,
	removeTempsPerCase,
	run,
	stage,
	WELL_FORMATTED,
} from "./lib/staged-gate-testkit.ts";

removeTempsPerCase();

const IGNORED_PATHS: Record<string, string> = {
	"docs/gen.js": BADLY_FORMATTED,
	"public/app.js": BADLY_FORMATTED,
	".claude/worktrees/agent-abc123/gen.js": BADLY_FORMATTED,
	".claude/settings.json": '{\n  "a": 1\n}\n',
	"skills-lock.json": '{\n  "a": 1\n}\n',
};

describe("the pre-commit Biome gate", () => {
	it("passes a commit whose every path Biome ignores", () => {
		const repo = fixture(IGNORED_PATHS);

		expect(run(repo, CHECK_STAGED).code).toBe(0);
	});

	it("fails that same commit without --no-errors-on-unmatched, saying no files were processed", () => {
		const repo = fixture(IGNORED_PATHS);

		const stripped = CHECK_STAGED.replace(" --no-errors-on-unmatched", "");
		expect(stripped, "the flag is gone from check:staged").not.toBe(
			CHECK_STAGED,
		);

		const { code, output } = run(repo, stripped);
		expect(code).not.toBe(0);
		expect(output).toContain("No files were processed");
	});

	it("still reports a staged file Biome does cover", () => {
		const repo = fixture({
			...IGNORED_PATHS,
			"scripts/bad.ts": BADLY_FORMATTED,
		});

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain("scripts/bad.ts");
	});

	it("covers a skill's own scripts under .claude", () => {
		const repo = fixture({
			".claude/skills/roadmap-edit/scripts/gen.js": BADLY_FORMATTED,
		});

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain(".claude/skills/roadmap-edit/scripts/gen.js");
	});

	it("passes a staged blob whose worktree copy a neighbour has since broken (#2429)", () => {
		const repo = fixture({ "scripts/mine.ts": WELL_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), BADLY_FORMATTED);

		const { code, output } = run(repo, CHECK_STAGED);
		expect(output).not.toContain("scripts/mine.ts");
		expect(code).toBe(0);
	});

	function runAdopted(
		repo: string,
		env: Record<string, string> = {},
	): { code: number; output: string } {
		fs.writeFileSync(
			path.join(repo, "package.json"),
			JSON.stringify({
				scripts: {
					"check:staged": "biome check --staged --no-errors-on-unmatched",
				},
				devDependencies: { "@biomejs/biome": "2.0.0" },
			}),
		);
		const command = inferCommands(repo).check_staged?.command ?? "";
		expect(command).toContain("biome-staged.js");
		return run(repo, command, { WFC_PLUGIN_ROOT: ROOT, ...env });
	}

	function runRelative(repo: string): { code: number; output: string } {
		fs.mkdirSync(path.join(repo, "node_modules", ".bin"), { recursive: true });
		fs.symlinkSync(
			path.join(ROOT, "node_modules", ".bin", "biome"),
			path.join(repo, "node_modules", ".bin", "biome"),
		);
		const relativePath = `./node_modules/.bin:${path.dirname(process.execPath)}:/usr/bin:/bin`;
		return runAdopted(repo, { PATH: relativePath });
	}

	it("passes a clean blob through a relative PATH entry, as in a main checkout (#4079)", () => {
		const { code, output } = runRelative(
			fixture({ "scripts/mine.ts": WELL_FORMATTED }),
		);
		expect(output).not.toContain("would not start");
		expect(code).toBe(0);
	});

	it("refuses a broken blob through a relative PATH entry, naming it (#4079)", () => {
		const { code, output } = runRelative(
			fixture({ "scripts/mine.ts": BADLY_FORMATTED }),
		);
		expect(code).toBe(1);
		expect(output).toContain("scripts/mine.ts");
	});

	it("passes that blob through an adopter's inferred check_staged (#2540)", () => {
		const repo = fixture({ "scripts/mine.ts": WELL_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), BADLY_FORMATTED);

		const { code, output } = runAdopted(repo);
		expect(output).not.toContain("scripts/mine.ts");
		expect(code).toBe(0);
	});

	it("refuses a broken staged blob through an adopter's inferred check_staged, naming it", () => {
		const repo = fixture({ "scripts/mine.ts": BADLY_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), WELL_FORMATTED);

		const { code, output } = runAdopted(repo);
		expect(code).not.toBe(0);
		expect(output).toContain("scripts/mine.ts");
	});

	it("refuses a staged blob whose worktree copy is clean, naming it", () => {
		const repo = fixture({ "scripts/mine.ts": BADLY_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), WELL_FORMATTED);

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain("scripts/mine.ts");
	});

	it("reads an unstaged tracked file a staged one imports", () => {
		const repo = fixture({
			"scripts/b.ts": 'import { a } from "./a.ts";\n\nexport const b = a;\n',
		});
		execFileSync("git", ["commit", "-qm", "b"], { cwd: repo });
		stage(repo, {
			"scripts/a.ts":
				'import { b } from "./b.ts";\n\nexport const a = 1;\nexport const c = b;\n',
		});

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain("noImportCycles");
	});

	it("passes an intent-to-add path, which the commit does not carry", () => {
		const repo = fixture({});
		fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(repo, "scripts/later.ts"), BADLY_FORMATTED);
		execFileSync("git", ["add", "-N", "--", "scripts/later.ts"], { cwd: repo });

		expect(run(repo, CHECK_STAGED).code).toBe(0);
	});

	it("is what .husky/pre-commit runs", () => {
		const hook = fs.readFileSync(
			path.join(ROOT, ".husky", "pre-commit"),
			"utf8",
		);

		expect(hook).toContain(
			`${coreCall("node", "scripts/lib/workflow-core-config.js")} command check_staged`,
		);
		expect(
			JSON.parse(
				fs.readFileSync(path.join(ROOT, ".claude/workflow-core.json"), "utf8"),
			).commands.check_staged,
		).toBe("npm run check:staged");
	});
});
