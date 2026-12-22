// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	CORE_ROOT,
	coreCall,
	cutHookBlock as cut,
	HOOK,
} from "./lib/precommit-gate-testkit.ts";
import {
	fixture,
	GATES_END,
	IN_HOOK,
} from "./lib/precommit-test-stamp-testkit.ts";

it("refuses a red pre-lock gate with exit 3 and its output, starting no suite and writing nothing, the hook's own stamp included (#1763)", () => {
	const f = fixture();
	fs.writeFileSync(path.join(f.root, "stub-gate-red"), "");
	f.edit("a.txt", "changed\n");
	f.edit("new.txt", "new\n");
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.indexKept).toBe(true);
	expect(r.gateRuns).toEqual(["lock=0 staged=a.txt,new.txt"]);
	expect(r.runs).toEqual([]);
	expect(r.out).toContain("gate: a lint finding in a.txt,new.txt");
	expect(r.out).toContain(
		"a pre-commit gate refused this commit (exit 1), so 'sh stub.sh' never started.",
	);
	expect(r.out).toContain("refused the commit, by pre-commit;");
	expect(r.out).not.toContain("before the commit takes the index lock");
	expect(fs.existsSync(path.join(f.gitDir, "wfc-precommit-stamp"))).toBe(false);
	expect(r.leftInGitDir).toEqual([]);
	expect(r.otherWorktrees).toEqual([]);
});

it("runs the gates before the pre-lock suite and again in the lock, where only the test gate stands down (#1763)", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.gateRuns).toEqual(["lock=0 staged=a.txt", "lock=1 staged=a.txt"]);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	const gatesAt = r.out.indexOf(
		"running the pre-commit hook's gates but its slow ones, before 'sh stub.sh'",
	);
	expect(gatesAt, r.out).toBeGreaterThan(-1);
	expect(gatesAt).toBeLessThan(
		r.out.indexOf("before the commit takes the index lock"),
	);
	expect(r.out).not.toContain(IN_HOOK);
	expect(r.leftInGitDir).toEqual([]);
});

it("ends the live hook's early gates on one line directly above its test gate, below every other core gate, with no switch to stop there (#1763)", () => {
	const lines = HOOK.replaceAll(CORE_ROOT, "").split("\n");
	expect(lines.filter((l) => l === GATES_END)).toHaveLength(1);
	const end = lines.indexOf(GATES_END);
	const above = lines.slice(0, end).join("\n");
	const below = lines.slice(end + 1);
	for (const gate of [
		"node scripts/check-ruff-introduced.js",
		"node scripts/check-format-staged.js",
	])
		expect(above).toContain(gate);
	expect(below.find((l) => !/^\s*(#|$)/.test(l))).toBe(
		'if ! range_set && ! lander_batch && ! lander_tested && { tg_cmd="$(node scripts/lib/test-gate.js commit)" || skip_undeclared; }; then',
	);
	const runners = new Set(
		below.join("\n").match(/\b(?:node|bash|sh) scripts\/\S+/g) ?? [],
	);
	expect([...runners].sort()).toEqual([
		"node scripts/in-flight-runs.js",
		"node scripts/lib/commit-key.js",
		"node scripts/lib/isolated-worktree.js",
		"node scripts/lib/test-gate.js",
		"node scripts/mutation-hold-gate.js",
		"node scripts/queue-run.js",
	]);
	expect(below.join("\n")).toContain("/wfc-precommit-stamp");
	expect(above).not.toContain("wfc-precommit-stamp");
	expect(
		cut(
			`if ! range_set && ! lander_batch && ! lander_tested && { tg_cmd="$(${coreCall("node", "scripts/lib/test-gate.js")} commit)" || skip_undeclared; }`,
			"fi",
		).replaceAll(CORE_ROOT, ""),
	).not.toMatch(/\$\{?_*[A-Z]/);
});
