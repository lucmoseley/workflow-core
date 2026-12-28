// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { shellQuote } from "../../../../scripts/lib/sh-quote.mts";
import {
	BASHRC,
	gitConfig,
	MAINTENANCE_OFF,
	newRepoSuite,
	pinned,
	sandbox,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js on an empty project", () => {
	it("commits the skeleton where a global gitignore hides .claude/settings.local.json, which stopped the #725 live trial", () => {
		const s = sandbox({
			globalIgnore: "**/.claude/settings.local.json\n",
			hooks: false,
		});
		const r = s.run();
		expect(r.status, r.stdout + r.stderr).toBe(0);
		expect(statusOf(r.stdout, "commit")).toBe("done");
		expect(s.git("ls-files", ".claude/settings.local.json")).toBe("");
		expect(s.git("status", "--porcelain", "--untracked-files=all")).toBe("");
	}, 340_000);

	it("--dry-run's clone row quotes a path a shell would misread (#3989)", () => {
		const s = sandbox({ tmpPrefix: "new-repo-$it's " });
		const r = s.run("--dry-run");
		expect(r.status, r.stdout + r.stderr).toBe(0);
		expect(r.stdout).toContain(
			`gh repo clone lucmoseley/tides ${shellQuote(s.clone)}, saving the inputs`,
		);
	});

	it("--dry-run runs every preflight check, prints each planned step, and writes nothing", () => {
		const s = sandbox();
		const r = s.run("--dry-run");
		expect(r.status, r.stdout + r.stderr).toBe(0);
		expect(statusOf(r.stdout, "preflight")).toBe("done");
		for (const step of [
			"github repo",
			"clone",
			"bashrc",
			"hook packages",
			"init-adopter",
			"first map",
			"project",
			"plugin reads",
			"commit",
			"push",
		])
			expect(statusOf(r.stdout, step), step).toBe("would");
		expect(r.stdout).toContain(
			`--marketplace-ref v1.10.0 --plugin-root ${shellQuote(pinned(s.home, "v1.10.0"))}`,
		);
		expect(r.stdout).toMatch(/^modules {8}none$/m);
		expect(r.stdout).toContain(
			[
				"  # --- tides, one alias per plan ---",
				"  alias td1='(cd ~/tides && CLAUDE_CONFIG_DIR=$HOME/.claude claude agents)'",
				"  alias td2='(cd ~/tides && CLAUDE_CONFIG_DIR=$HOME/.claude2 claude agents)'",
				"  alias td3='(cd ~/tides && CLAUDE_CONFIG_DIR=$HOME/.claude3 claude agents)'",
				"  # --- end tides block ---",
			].join("\n"),
		);
		expect(fs.readFileSync(s.rc, "utf8")).toBe(BASHRC);
		expect(s.readBackups()).toEqual([]);
		expect(s.readState()).toBeNull();
		expect(fs.existsSync(s.clone)).toBe(false);
		expect(fs.readdirSync(path.join(s.sb, "github"))).toEqual([]);
		expect(
			s
				.readCalls()
				.map((c) => c.slice(0, 2).join(" "))
				.sort(),
		).toEqual([
			"api repos/lucmoseley/workflow-core/tags",
			"auth status",
			"repo view",
		]);
	});
});

describe("new-repo.js test sandbox", () => {
	it("keeps the suite's maintenance switch-off with the hooks off and on (#1655)", () => {
		expect(gitConfig(sandbox({ hooks: false }).env)).toEqual({
			...MAINTENANCE_OFF,
			"core.hooksPath": "/dev/null",
		});
		expect(gitConfig(sandbox({ hooks: true }).env)).toEqual({
			...MAINTENANCE_OFF,
			"core.hooksPath": "",
		});
	});

	it("keeps maintenance switched off on the receiving side of a local push (#1655)", () => {
		const s = sandbox({ hooks: false });
		const bare = path.join(s.sb, "github/probe.git");
		const git = (cwd: string, ...a: string[]) =>
			execFileSync("git", a, { cwd, encoding: "utf8", env: s.env });
		git(s.sb, "init", "-q", "--bare", bare);
		fs.writeFileSync(
			path.join(bare, "hooks/pre-receive"),
			`#!/bin/sh\nfor k in ${Object.keys(MAINTENANCE_OFF).join(" ")}; do echo "$k=$(git config --get $k)" >&2; done\nexit 1\n`,
			{ mode: 0o755 },
		);
		const work = path.join(s.sb, "probe");
		git(s.sb, "init", "-q", work);
		git(work, "commit", "-q", "--allow-empty", "-m", "probe");
		const r = spawnSync("git", ["push", bare, "main"], {
			cwd: work,
			encoding: "utf8",
			env: s.env,
		});
		for (const [k, v] of Object.entries(MAINTENANCE_OFF))
			expect(r.stderr).toMatch(new RegExp(`^remote: ${k}=${v} *$`, "m"));
	});
});

describe("new-repo.js preflight: a run that will fail creates nothing", () => {
	it("refuses, exit 2, where the core has no release tag, offering a release cut as the manual step, and never falls back to a directory", () => {
		const s = sandbox({ tags: ["nightly", "v2"] });
		const r = s.run();
		expect(r.status).toBe(2);
		expect(r.stdout).toMatch(
			/^preflight {6}STOPPED — lucmoseley\/workflow-core has no vX\.Y\.Z release tag/m,
		);
		expect(r.stdout).toContain(
			"Manual step: cut a workflow-core release first",
		);
		expect(s.readState()).toBeNull();
		expect(fs.existsSync(s.clone)).toBe(false);
	});

	it("refuses, exit 2, a name that belongs to a repo this script did not make", () => {
		const s = sandbox();
		fs.mkdirSync(path.join(s.sb, "github/lucmoseley"), { recursive: true });
		const bare = path.join(s.sb, "github/lucmoseley/tides.git");
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
		const seed = path.join(s.sb, "seed");
		execFileSync("git", ["init", "-q", "-b", "main", seed]);
		execFileSync("git", [
			"-C",
			seed,
			"-c",
			"user.name=x",
			"-c",
			"user.email=x@x",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"theirs",
		]);
		execFileSync("git", ["-C", seed, "push", "-q", bare, "main"]);
		fs.writeFileSync(
			path.join(s.sb, "github/lucmoseley/tides.json"),
			JSON.stringify({ private: true, labels: [], issues: [] }),
		);
		const r = s.run();
		expect(r.status).toBe(2);
		expect(r.stdout).toContain(
			"Manual step: that name belongs to a repo this script did not make — pick another name or delete it on GitHub yourself\nThen start again: /new-repo",
		);
		expect(fs.existsSync(s.clone)).toBe(false);
		expect(
			s.readCalls().some((c) => c[0] === "repo" && c[1] === "create"),
		).toBe(false);
	});

	it("refuses, exit 2, where ~/<name> is taken by something that is not its clone", () => {
		const s = sandbox();
		fs.mkdirSync(s.clone);
		fs.writeFileSync(path.join(s.clone, "notes.txt"), "mine\n");
		const r = s.run();
		expect(r.status).toBe(2);
		expect(r.stdout).toMatch(
			/STOPPED — ~\/tides exists and is not this script's clone/,
		);
		expect(r.stdout).toContain(
			"Manual step: move ~/tides aside, or pick another name",
		);
		expect(s.readState()).toBeNull();
		expect(fs.readFileSync(path.join(s.clone, "notes.txt"), "utf8")).toBe(
			"mine\n",
		);
	});

	it("refuses, exit 2, with gh logged out, before reading anything else, naming gh auth login as the way out", () => {
		const s = sandbox();
		fs.writeFileSync(path.join(s.sb, "fail/auth"), "");
		const r = s.run();
		expect(r.status).toBe(2);
		expect(r.stdout).toContain(
			"Manual step: log gh in: run `gh auth login` in a terminal",
		);
		expect(s.readCalls()).toEqual([["auth", "status"]]);
	});
});
