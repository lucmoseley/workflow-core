// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineCommitFixture } from "./hook-cost-testkit.ts";
import { run, temps } from "./precommit-gate-lib-testkit.ts";
import { ROOT } from "./precommit-gate-testkit.ts";

describe("index_held (#5889)", () => {
	const marked = (between: string) =>
		run(`t="$(index_tree)"\n${between}\nindex_held "$t"\necho HELD`, {
			committed: { "a.txt": "a\n" },
			staged: { "b.txt": "b\n" },
		});

	it("passes an index the steps after the mark left as it was", () => {
		const { code, output } = marked("echo dirty > a.txt");
		expect(code).toBe(0);
		expect(output).toContain("HELD");
	});

	it("refuses an index a step staged a path into after the mark, naming the path", () => {
		const { code, output } = marked("echo x > stray && git add stray");
		expect(code).toBe(1);
		expect(output).toContain("changed what this commit stages");
		expect(output).toContain("  A\tstray");
		expect(output).not.toContain("HELD");
	});

	it("refuses an index a step unstaged a path from after the mark", () => {
		const { code, output } = marked("git rm -q --cached b.txt");
		expect(code).toBe(1);
		expect(output).toContain("  D\tb.txt");
	});
});

describe("the hook's index hold on a real commit (#5934)", () => {
	const commitFixture = defineCommitFixture();

	function commit(gitleaksBody: string, local?: string, gates?: string) {
		const c = commitFixture("index-hold-");
		temps.push(c.fx.dir);
		fs.writeFileSync(
			path.join(c.fx.repo, ".claude", "workflow-core.json"),
			'{ "contract": 1, "commands": { "check_staged": "git add notes.txt" } }\n',
		);
		fs.writeFileSync(path.join(c.wt.wt, "notes.txt"), "a restaged note\n");
		const stub = path.join(c.fx.dir, "bin", "gitleaks");
		fs.writeFileSync(stub, `#!/bin/sh\n${gitleaksBody}\n`, { mode: 0o755 });
		if (local !== undefined) {
			fs.mkdirSync(path.join(c.wt.wt, ".husky"), { recursive: true });
			fs.writeFileSync(path.join(c.wt.wt, ".husky", "pre-commit.local"), local);
		}
		const hookArgs = gates === undefined ? [] : [`--gates=${gates}`];
		const r = spawnSync(
			"sh",
			[path.join(ROOT, ".husky", "pre-commit"), ...hookArgs],
			{
				cwd: c.wt.wt,
				env: { ...c.env, WFC_GITLEAKS: stub },
				encoding: "utf8",
			},
		);
		const staged = c.wt.git("show", ":notes.txt");
		const stamp = path.join(c.wt.gitDir, "wfc-precommit-stamp");
		return {
			code: r.status,
			output: `${r.stdout}${r.stderr}`,
			staged,
			stamp: fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8").trim() : "",
			tree: c.wt.git("write-tree").trim(),
		};
	}

	it("passes a range run check_staged restaged, the restage inside the mark (#8106)", () => {
		const { code, output, staged } = commit("exit 0", undefined, "range");
		expect(output).not.toContain("changed what this commit stages");
		expect(code).toBe(0);
		expect(staged).toBe("a restaged note\n");
	});

	it("refuses a commit when a gate after the mark stages a path, naming the path", () => {
		const { code, output } = commit("echo x > stray && git add stray");
		expect(output).toContain("changed what this commit stages");
		expect(output).toContain("  A\tstray");
		expect(code).toBe(1);
	});

	it("passes a path pre-commit.local stages in the lander's run, stamping the tree the gates judged rather than the one it left (#8106)", () => {
		const r = commit("exit 0", "echo y > late && git add late\n", "all");
		expect(r.output).not.toContain("changed what this commit stages");
		expect(r.code).toBe(0);
		expect(r.stamp).not.toBe("");
		expect(r.stamp).not.toBe(r.tree);
	});
});
