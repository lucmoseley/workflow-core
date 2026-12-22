// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

const plantMessageGate = (root: string) =>
	fs.writeFileSync(
		path.join(root, ".husky/commit-msg"),
		'#!/usr/bin/env sh\necho "message: $(cat "$1") cites no ticket" >&2\nexit 1\n',
		{ mode: 0o755 },
	);

it.each([
	["a commit", false],
	["--check", true],
])(
	"refuses a bad message before any test starts under %s, naming the test as not run",
	(_, check) => {
		const f = fixture();
		plantMessageGate(f.root);
		f.edit("a.txt", "changed\n");
		const r = f.commitPaths({ check });
		expect(r.code).toBe(3);
		expect(r.landed).toBe(false);
		expect(r.out).toContain("message: m cites no ticket");
		expect(r.out).toContain("commit-paths: not run: 'sh stub.sh'");
		expect(r.runs).toEqual([]);
	},
);

it("reports a bad message and a pre-commit gate's finding together, before any test starts", () => {
	const f = fixture();
	plantMessageGate(f.root);
	fs.writeFileSync(path.join(f.root, "stub-gate-red"), "");
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("message: m cites no ticket");
	expect(r.out).toContain("gate: a lint finding in a.txt");
	expect(r.out).toContain("by commit-msg, pre-commit");
	expect(r.runs).toEqual([]);
});
