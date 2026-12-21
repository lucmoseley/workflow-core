// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { initPaths } from "../../../../scripts/lib/init-adopter-core.js";
import { runInProcess } from "../../../../scripts/lib/run-in-process.js";
import {
	builtThrough,
	newRepoSuite,
	readScratchLeft,
	SOURCE,
	SOURCE_IGNORE,
	sandbox,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("--dry-run names the source repo's licence and workflows, its test command, and the negations, and writes nothing", () => {
		const s = sandbox({ source: SOURCE_IGNORE });
		const r = s.run("--dry-run");
		expect(r.status, r.stdout + r.stderr).toBe(0);
		expect(r.stdout).toContain(
			"source repo    would — make octo/surf-lib's trunk main, pushed with the skeleton commit; push its tags to lucmoseley/tides; upstream fetch-only\n  licence: MIT License\n  workflows: .github/workflows/ci.yml — GitHub Actions runs them in lucmoseley/tides on their own triggers\n",
		);
		expect(r.stdout).toContain("--modules '' ");
		expect(r.stdout).toContain(
			"modules        none\n  commands: test: npm run test (package.json)\n",
		);
		expect(r.stdout).toContain(
			"set aside      would — move AGENTS.md to docs/source/AGENTS.source.md, move .husky/pre-commit to .husky/pre-commit.local\n",
		);
		expect(r.stdout).toContain(
			"gitignore      would — append negations to .gitignore for CLAUDE.md\n",
		);
		expect(r.stdout).toContain(
			'source docs    would — register the source repo\'s docs in docs/doc-map.md §A under "Source repo docs (octo/surf-lib)", class source-of-truth\n',
		);
		expect(r.stdout).toContain(
			`reconcile      would — "Reconcile octo/surf-lib's agent instructions with the core's" under the first map, labelled wayfinder:grilling + takes:wayfinder, unassigned\n`,
		);
		expect(s.readState()).toBeNull();
		expect(fs.existsSync(s.clone)).toBe(false);
		expect(readScratchLeft(s)).toEqual([]);
		expect(
			s
				.readCalls()
				.some((c) => c.join(" ").startsWith(`repo clone ${SOURCE} `)),
		).toBe(true);
	});

	it("gives the same git check-ignore verdict on init's paths before init writes them as after, and init writes no path outside that list", () => {
		const s = sandbox();
		const repo = path.join(s.sb, "verdict");
		execFileSync("git", ["init", "-q", "-b", "main", repo], { env: s.env });
		fs.writeFileSync(
			path.join(repo, ".gitignore"),
			".husky/\ndocs/*.json\n/AGENTS.md\n*.md\n!README.md\n.claude/*.json\n!/.claude/settings.json\n",
		);
		const paths: string[] = initPaths(["roadmap"]);
		const readIgnoreVerdict = () =>
			spawnSync("git", ["check-ignore", "-v", "-n", "--stdin"], {
				cwd: repo,
				input: `${paths.join("\n")}\n`,
				encoding: "utf8",
				env: s.env,
			}).stdout;
		const before = readIgnoreVerdict();
		expect(before).toMatch(/\.husky\/\t\.husky\/pre-commit$/m);
		expect(before).toMatch(
			/:!\/\.claude\/settings\.json\t\.claude\/settings\.json$/m,
		);
		expect(before).toMatch(/^::\tscripts\/browse\.py$/m);
		const init = runInProcess(
			path.resolve(__dirname, "../../../../scripts/init-adopter.js"),
			[
				"--root",
				repo,
				"--founder",
				"Test Founder",
				"--modules",
				"roadmap",
				"--no-tracker",
				"--no-plugin-install",
			],
			{ cwd: repo, env: { ...s.env, CLAUDE_PROJECT_DIR: repo } },
		);
		expect(init.status, init.stdout + init.stderr).toBe(0);
		expect(readIgnoreVerdict()).toBe(before);
		const written = execFileSync(
			"git",
			["ls-files", "--others", "--exclude-standard", "--ignored", "-o"],
			{ cwd: repo, encoding: "utf8", env: s.env },
		);
		const untracked = execFileSync("git", ["ls-files", "--others"], {
			cwd: repo,
			encoding: "utf8",
			env: s.env,
		});
		const all = [...new Set(`${written}${untracked}`.split("\n"))].filter(
			Boolean,
		);
		expect(all).toContain(".claude/workflow-core.json");
		expect(all.filter((f) => !paths.includes(f))).toEqual([]);
	}, 60_000);

	it("stops, exit 2, where origin's main is not an ancestor of the clone's main, offering a hand settle and a --resume re-run as the way out", () => {
		const s = builtThrough("source repo", true);
		s.git(
			"-c",
			"core.hooksPath=/dev/null",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"pushed from elsewhere",
		);
		s.git("push", "-q", "origin", "main");
		s.git("reset", "-q", "--hard", "HEAD~1");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toMatch(
			/^source repo {4}STOPPED — lucmoseley\/tides's main is not an ancestor of ~\/tides's main: the two have diverged$/m,
		);
		expect(r.stdout).toContain(
			"Manual step: settle ~/tides's main against origin/main by hand\nThen re-run: node .claude/skills/new-repo/scripts/new-repo.js --resume tides --no-plugin-install\n",
		);
		expect(fs.existsSync(path.join(s.clone, "CLAUDE.md"))).toBe(false);
	}, 60_000);
});
