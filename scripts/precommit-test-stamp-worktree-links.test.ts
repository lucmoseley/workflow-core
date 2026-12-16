// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

function needsGen(config: object) {
	const f = fixture({ config: JSON.stringify(config) });
	f.git("add", "-f", ".claude/workflow-core.json");
	f.git("commit", "-qm", "config", "--no-verify");
	fs.rmSync(path.join(f.root, "stub.log"), { force: true });
	fs.writeFileSync(path.join(f.root, "stub-needs-gen"), "");
	fs.writeFileSync(path.join(f.root, "gen.txt"), "generated\n");
	f.edit("a.txt", "changed\n");
	return f;
}

it("links each gitignored path worktreeLinks declares into the pre-lock worktree, skipping one the checkout lacks, so a suite reading it goes green (#1767)", () => {
	const f = needsGen({
		commands: { test: "sh stub.sh" },
		worktreeLinks: ["gen.txt", "absent/none.txt"],
	});
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(f.git("ls-files", "--", "gen.txt").trim()).toBe("");
	expect(fs.readFileSync(path.join(f.root, "gen.txt"), "utf8")).toBe(
		"generated\n",
	);
	expect(r.otherWorktrees).toEqual([]);
});

it("refuses a pre-lock suite red on an undeclared gitignored file, naming worktreeLinks as the way round (#1767)", () => {
	const f = needsGen({ commands: { test: "sh stub.sh" } });
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("stub: gen.txt is missing");
	expect(r.out).toContain(
		"name it in `worktreeLinks` in .claude/workflow-core.json",
	);
});
