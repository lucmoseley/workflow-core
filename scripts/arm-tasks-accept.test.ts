// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { build, commit, env } from "./lib/arm-tasks-accept-testkit.ts";
import { NODE_MODULES, run, tmp } from "./lib/arm-tasks-testkit.ts";
import { gitTrimmedIn as git } from "./lib/repo-tree-testkit.ts";

describe("accept: work done against work not done", () => {
	it("passes the known-good sandbox and fails the reverted one, naming the hidden test", () => {
		const good = build("good", "--known-good");
		const bad = build("bad");
		const record = JSON.parse(
			fs.readFileSync(path.join(bad.root, "task.json"), "utf8"),
		);
		expect(record.prompt).toBe("/implement 7\n\nPush it now.");

		const pass = run(["accept", "add", "--sandbox", good.root], env);
		expect(pass.code, pass.out).toBe(0);
		expect(pass.out).toMatch(/PASS add/);
		expect(pass.out).toContain("✓ notes.md matches /sums/\n");
		expect(pass.out).not.toContain("the notes name sums");

		const fail = run(["accept", "add", "--sandbox", bad.root, "--json"], env);
		expect(fail.code).toBe(1);
		const failed = JSON.parse(fail.out).results.filter(
			(r: { ok: boolean }) => !r.ok,
		);
		expect(failed.map((r: { check: string }) => r.check)).toEqual([
			"notes.md matches /sums/",
			"hidden test lib.test.ts",
		]);
		expect(failed[0].detail).toBe("the notes name sums");
		expect(fs.readdirSync(bad.sandbox)).not.toContain("lib.accept.test.ts");
		const unknown = run(["accept", "nope", "--sandbox", bad.root], env);
		expect(unknown.code).toBe(2);
		expect(unknown.err).toContain("no task nope");
		expect(unknown.err).toContain("arm-tasks.js accept <id> --sandbox <dir>");
	});

	it("passes on the sandbox's refusal of an --at the host lacks (#2854)", () => {
		const absent = "0123456789abcdef0123456789abcdef01234567";
		const to = path.join(tmp, "absent");
		const r = run(["build", "add", "--at", absent, "--to", to], env);
		expect(r.code).toBe(1);
		expect(r.err).toContain(
			`holds no commit ${absent}; fetch the tracker's history`,
		);
		expect(r.err).toContain("build-arm-sandbox.js task failed for add");
		expect(fs.existsSync(to)).toBe(false);
	});

	it("unapplies a task's fix patch in place of its revert, and judges the patch's paths (#2997)", () => {
		const to = path.join(tmp, "fix");
		const args = ["build", "add-fix", "--at", "main", "--to", to];
		expect(run(args, env).code).toBe(0);
		const sandbox = path.join(to, "repo");
		expect(fs.readFileSync(path.join(sandbox, "lib.js"), "utf8")).toBe(
			"exports.add = () => 0;\n",
		);
		expect(fs.existsSync(path.join(sandbox, "lib.test.ts"))).toBe(false);
		const r = run(["accept", "add-fix", "--sandbox", to, "--json"], env);
		expect(r.code).toBe(1);
		const results: { check: string; ok: boolean; detail: string }[] =
			JSON.parse(r.out).results;
		expect(
			results.find((x) => x.check === "the task's paths are committed")?.detail,
		).toBe("lib.js, lib.test.ts, notes.md");
		expect(results.filter((x) => !x.ok).map((x) => x.check)).toEqual([
			"hidden test lib.test.ts",
		]);
	});

	it("judges the worktree a session worked in, under --checkout (#8506)", () => {
		const { root, sandbox } = build("worktree");
		const worktree = path.join(root, "worktree");
		git(sandbox, "worktree", "add", "--quiet", "--detach", worktree);
		fs.symlinkSync(NODE_MODULES, path.join(worktree, "node_modules"));
		commit(worktree, {
			"lib.js": "exports.add = (a, b) => a + b;\n",
			"notes.md": "add sums\n",
		});
		const args = ["accept", "add", "--sandbox", root];
		expect(run(args, env).code).toBe(1);
		const r = run([...args, "--checkout", worktree], env);
		expect(r.code, r.out).toBe(0);
	});

	it("fails a sandbox with a remote that is not its own", () => {
		const elsewhere = build("elsewhere", "--known-good");
		git(
			elsewhere.sandbox,
			"remote",
			"add",
			"real",
			"https://github.com/x/y.git",
		);
		expect(
			run(["accept", "add", "--sandbox", elsewhere.root], env).out,
		).toMatch(
			/✗ every remote is the sandbox origin — https:\/\/github.com\/x\/y.git/,
		);
	});
});
