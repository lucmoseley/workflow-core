// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { stampFile, stampVariable } from "./lib/commit-key.js";
import { fixture, reason } from "./lib/precommit-test-stamp-testkit.ts";

it("runs the test in the lock on another gate's stamp matching the commit's changes (#1904)", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const r = f.commit(
		f.stamp(path.join(f.gitDir, "wfc-1.mutation-stamp"), "mutation"),
	);
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(reason("changes that do not match"));
});

it("lets a second gate write and read a stamp of its own, the test gate's untouched (#1904)", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const run = "wfc-1";
	const testStamp = f.stamp(stampFile("test", f.gitDir, run));
	const testKey = fs.readFileSync(testStamp, "utf8");
	const mutationStamp = f.stamp(
		stampFile("mutation", f.gitDir, run),
		"mutation",
	);
	expect(mutationStamp).not.toBe(testStamp);
	expect(stampVariable("test")).toBe("WFC_TEST_STAMP");
	expect(stampVariable("mutation")).not.toBe(stampVariable("test"));
	expect(f.standDown("mutation", mutationStamp).status).toBe(0);
	expect(f.standDown("test", testStamp).status).toBe(0);
	expect(fs.readFileSync(testStamp, "utf8")).toBe(testKey);
	const crossed = f.standDown("test", mutationStamp);
	expect(crossed.status).toBe(1);
	expect(crossed.stdout).toBe("changes that do not match\n");
});
