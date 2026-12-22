// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { installCommitMsgHook } from "./lib/commit-msg-testkit.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";
import {
	CONFIG,
	commit,
	config,
	expectRefused,
	git,
	hooks,
	seed,
	weakensLineSandbox,
	write,
} from "./lib/weakens-line-testkit.ts";

// code-edges loads: ../docs/agents/rules/weakens-line.txt

weakensLineSandbox();

describe("check-weakens-line (#2235)", () => {
	describe("reads the lines git records (#3075)", () => {
		const Scissors = "# ------------------------ >8 ------------------------";
		beforeEach(() => {
			write(CONFIG, config({ modules: ["site"] }));
			seed();
			write(CONFIG, config({ modules: ["site"], disabled: ["guard-x.sh"] }));
			git("add", "-A");
		});

		it("passes a -m message opening on #N, whose Weakens: line git keeps", () => {
			const r = git(
				"commit",
				"-q",
				"-m",
				"#123 off\n\nWeakens: guard-x.sh — #1",
			);
			expect(r.status, r.stdout + r.stderr).toBe(0);
		});

		it("passes a -F message naming it below a scissors line, which git records", () => {
			expect(
				commit(`off\n${Scissors}\nWeakens: guard-x.sh — #1\n`).status,
			).toBe(0);
		});

		it("refuses one naming it only below the scissors line under cleanup=scissors, which git cuts", () => {
			const file = path.join(hooks, "..", `${path.basename(hooks)}-msg`);
			fs.writeFileSync(file, `off\n${Scissors}\nWeakens: guard-x.sh — #1\n`);
			const r = git(
				"-c",
				"commit.cleanup=scissors",
				"commit",
				"-q",
				"-F",
				file,
			);
			fs.rmSync(file, { force: true });
			expectRefused(
				{ status: r.status, out: r.stdout + r.stderr },
				"guard-x.sh",
			);
		});
	});

	it("judges a pathspec commit's temporary index, as commit-paths.js commits", () => {
		write(CONFIG, config({ modules: ["site"] }));
		write("b.md", "b\n");
		seed();
		write(CONFIG, config({ modules: [] }));
		write("b.md", "c\n");
		git("add", "b.md");
		const r = git("commit", "-q", "-m", "off", "--", CONFIG);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Weakens: site");
	});

	it("names only the weakening a Weakens: line leaves out", () => {
		write(CONFIG, config({ modules: ["site"] }));
		seed();
		write(CONFIG, config({ modules: [], disabled: ["guard-x.sh"] }));
		const r = commit("off\n\nWeakens: guard-x.sh — #1\n");
		expectRefused(r, "site");
		expect(r.out).not.toContain("Weakens: guard-x.sh — <why>");
	});

	it("refuses a commit run under a gate's WFC_<NAME>_OFF stand-down until a Weakens: line names the variable, and passes one set empty (#2394)", () => {
		const buildOff = (v: string) => ({ WFC_UPSTREAM_RECORD_OFF: v });
		write("notes.md", "a\n");
		seed();
		write("notes.md", "b\n");
		expect(commit("empty", buildOff("")).status).toBe(0);
		write("notes.md", "c\n");
		expectRefused(commit("lock", buildOff("1")), "WFC_UPSTREAM_RECORD_OFF");
		expect(
			commit(
				"lock\n\nWeakens: WFC_UPSTREAM_RECORD_OFF — GitHub down, #1\n",
				buildOff("1"),
			).status,
		).toBe(0);
	});

	it("passes a repo's first commit, which has no HEAD to weaken", () => {
		const fresh = mkScratchDir("weakens-line-fresh-");
		try {
			const run = (...args: string[]) =>
				spawnSync("git", args, { cwd: fresh, encoding: "utf8" });
			run("init", "-q", "-b", "main", ".");
			run("config", "user.email", "test@example.com");
			run("config", "user.name", "test");
			run("config", "core.hooksPath", hooks);
			fs.mkdirSync(path.join(fresh, ".claude"));
			fs.writeFileSync(
				path.join(fresh, CONFIG),
				config({ disabled: ["guard-x.sh"] }),
			);
			run("add", "-A");
			const r = run("commit", "-qm", "init");
			expect(r.status).toBe(0);
			expect(r.stdout + r.stderr).toContain(
				"no HEAD, so nothing existed to weaken",
			);
		} finally {
			fs.rmSync(fresh, { recursive: true, force: true });
		}
	});
	it("refuses, naming git, where WFC_GIT names a git that exits 1 (#2864)", () => {
		const shim = path.join(hooks, "git");
		fs.writeFileSync(shim, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		write("b.md", "b\n");
		const r = commit("b", { WFC_GIT: shim });
		expect(r.status, r.out).toBe(1);
		expect(r.out).toContain("git rev-parse HEAD would not answer");
	});
});

describe(".husky/commit-msg runs check-weakens-line.js (#2235)", () => {
	beforeEach(() => {
		installCommitMsgHook(hooks);
	});

	it("refuses an unnamed weakening on an ordinary commit", () => {
		write(CONFIG, config({ modules: ["site"] }));
		seed();
		write(CONFIG, config({ modules: [] }));
		expectRefused(commit("off"), "site");
	});

	it("stands down on a merge, whose joined commits were judged on their own", () => {
		write(CONFIG, config({ modules: ["site"] }));
		seed();
		git("checkout", "-q", "-b", "side");
		write(CONFIG, config({ modules: [] }));
		expect(commit("off\n\nWeakens: site — #1\n").status).toBe(0);
		git("checkout", "-q", "main");
		write("b.md", "b\n");
		seed();
		const r = git("merge", "--no-ff", "-q", "-m", "merge side", "side");
		expect(r.status, r.stderr).toBe(0);
	});
});
