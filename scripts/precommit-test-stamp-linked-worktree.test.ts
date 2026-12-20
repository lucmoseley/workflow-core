// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { cutHookBlock, hookLine } from "./lib/precommit-gate-testkit.ts";
import {
	fixture,
	GATES_END,
	temps,
} from "./lib/precommit-test-stamp-testkit.ts";
import { buildLoadavgLine } from "./lib/proc-fake.ts";

// guess, #8300
const HANG_MS = 15_000;

function linkedWorktree(gate: string) {
	const f = fixture();
	const worktree = `${f.root}-linked`;
	temps.push(worktree);
	f.git("worktree", "add", "-q", "--detach", worktree);
	fs.cpSync(path.join(f.root, ".claude"), path.join(worktree, ".claude"), {
		recursive: true,
	});
	fs.writeFileSync(
		path.join(f.root, ".husky/pre-commit"),
		[
			"#!/usr/bin/env sh",
			"set -e",
			cutHookBlock(
				"# shellcheck source=scripts/lib/hook-root.sh",
				hookLine("command -v hook_bound"),
			),
			gate,
			GATES_END,
			"",
		].join("\n"),
	);
	f.edit("a.txt", "changed\n");
	fs.writeFileSync(path.join(worktree, "a.txt"), "changed\n");
	return { f, worktree };
}

it("kills a pre-lock gate that outlives the hook limit in a linked worktree, naming it, so the commit is refused and never hangs (#8300)", () => {
	const { f, worktree } = linkedWorktree("node stub-hang.js");
	fs.writeFileSync(
		path.join(worktree, "stub-hang.js"),
		`setTimeout(() => {}, ${HANG_MS});\n`,
	);
	const loadavg = path.join(f.root, "stub-loadavg");
	fs.writeFileSync(loadavg, buildLoadavgLine(0));
	vi.stubEnv("WFC_LOADAVG", loadavg);
	vi.stubEnv("WFC_HOOK_LIMIT_S", "1");
	const r = f.commitPaths({ cwd: worktree });
	expect(r.out).toContain("pre-commit: stub-hang.js ran past its 1 s limit");
	expect(r.code).toBe(3);
	expect(r.runs).toEqual([]);
});

it("hands a pre-lock gate in a linked worktree the project directory the gate gets in the lock (#8300)", () => {
	const { f, worktree } = linkedWorktree(
		`echo "dir=\${CLAUDE_PROJECT_DIR-unset} args=$*" >> stub-dir.log`,
	);
	const r = f.commitPaths({ cwd: worktree });
	expect(r.code, r.out).toBe(0);
	expect(r.out).toContain("running the pre-commit hook's gates");
	const seen = fs.readFileSync(path.join(worktree, "stub-dir.log"), "utf8");
	expect([...new Set(seen.trimEnd().split("\n"))]).toEqual([
		`dir=${f.root} args=`,
	]);
});
