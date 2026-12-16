// @vitest-environment node
// #5569

import { expect, it } from "vitest";
import { fixture, PUSH } from "./lib/precommit-test-stamp-testkit.ts";

it("runs nothing before the lock where the test is gated at push", () => {
	const f = fixture({
		config: PUSH,
	});
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual([]);
	expect(r.out).not.toContain("before the commit takes the index lock");
});

it("runs nothing before the lock where no test command is declared", () => {
	const f = fixture({ config: JSON.stringify({ commands: {} }) });
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.out).not.toContain("before the commit takes the index lock");
});

it("runs nothing before the lock on an unreadable config, leaving the hook's refusal the only one", () => {
	const f = fixture({ config: "{ not json" });
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.runs).toEqual([]);
	expect(r.out).not.toContain("before the commit takes the index lock");
	expect(r.out.match(/BROKEN/g)).toHaveLength(1);
	expect(r.out).toContain("husky - pre-commit script failed");
});
