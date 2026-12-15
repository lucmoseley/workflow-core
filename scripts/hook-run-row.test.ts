// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { readProjectRuns } from "./lib/commit-runs-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { gitIn, registerTempCleanup } from "./lib/precommit-gate-harness.js";
import { ROOT } from "./lib/precommit-gate-testkit.ts";

const temps = registerTempCleanup();

const PRE_COMMIT = `#!/bin/sh
set -e
hrow_t0=""; read -r hrow_t0 _ </proc/uptime
. "$WFC_PLUGIN_ROOT/scripts/lib/precommit-gate.sh"
hrow_begin :
wfc_gates=all
hrow_mark branch
if [ -f refuse ]; then hrow_mark eslint; exit 1; fi
hrow_mark stamp
`;

const template = defineTemplate((root) => {
	const git = gitIn(root);
	git("init", "-q", "-b", "main", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	const hooks = path.join(root, ".hooks");
	fs.mkdirSync(hooks);
	fs.writeFileSync(path.join(hooks, "pre-commit"), PRE_COMMIT, { mode: 0o755 });
	fs.copyFileSync(
		path.join(ROOT, ".husky", "pre-merge-commit"),
		path.join(hooks, "pre-merge-commit"),
	);
	fs.chmodSync(path.join(hooks, "pre-merge-commit"), 0o755);
	git("config", "core.hooksPath", ".hooks");
	fs.writeFileSync(
		path.join(root, ".git", "info", "exclude"),
		"/.hooks/\n/refuse\n",
	);
	git("commit", "-q", "--allow-empty", "--no-verify", "-m", "base");
});

function repo() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-run-row-"));
	temps.push(dir);
	const root = path.join(dir, "repo");
	template.instantiate(root);
	const config = path.join(dir, "config");
	const git = (env: NodeJS.ProcessEnv, ...args: string[]) =>
		spawnSync("git", args, {
			cwd: root,
			encoding: "utf8",
			env: {
				...process.env,
				WFC_PLUGIN_ROOT: ROOT,
				CLAUDE_CONFIG_DIR: config,
				CLAUDE_PROJECT_DIR: root,
				...env,
			},
		});
	const hookRows = () =>
		readProjectRuns(config).filter((r) => r.kind === "hook");
	return { root, git, hookRows };
}

it("writes one row per git commit, routed git-commit, and keeps the hook's silence and exit (#8054)", () => {
	const r = repo();

	const done = r.git({}, "commit", "-q", "--allow-empty", "-m", "one");

	expect(done.status, done.stderr).toBe(0);
	expect(done.stderr).toBe("");
	const rows = r.hookRows();
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({
		route: "git-commit",
		gate_set: "all",
		exit: 0,
		outcome: "passed",
		worktree: r.root,
	});
	const row = rows[0] as { ms: Record<string, number>; wall_ms: number };
	expect(Object.keys(row.ms).sort()).toEqual(["branch", "glue", "stamp"]);
	expect(Object.values(row.ms).reduce((a, b) => a + b, 0)).toBe(row.wall_ms);
});

it("names the shell gate a refused commit stopped in, with the hook's own exit (#8054)", () => {
	const r = repo();
	fs.writeFileSync(path.join(r.root, "refuse"), "");

	const done = r.git({}, "commit", "-q", "--allow-empty", "-m", "one");

	expect(done.status).toBe(1);
	expect(r.hookRows()).toEqual([
		expect.objectContaining({
			exit: 1,
			outcome: "refused",
			refusing_hook: "pre-commit",
			refusing_row: "eslint",
		}),
	]);
});

it("routes a clean hand merge's gate run hand-merge, and a caller's own route through (#8054)", () => {
	const r = repo();
	gitIn(r.root)("checkout", "-q", "-b", "side");
	gitIn(r.root)("commit", "-q", "--allow-empty", "--no-verify", "-m", "side");
	gitIn(r.root)("checkout", "-q", "main");
	gitIn(r.root)("commit", "-q", "--allow-empty", "--no-verify", "-m", "main");

	const merged = r.git({}, "merge", "-q", "--no-edit", "side");
	const landed = r.git(
		{ WFC_HOOK_ROUTE: "lander" },
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"two",
	);

	expect(merged.status, merged.stderr).toBe(0);
	expect(landed.status, landed.stderr).toBe(0);
	expect(r.hookRows().map((row) => row.kind === "hook" && row.route)).toEqual([
		"hand-merge",
		"lander",
	]);
});
