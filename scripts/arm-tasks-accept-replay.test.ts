// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { build, commit, env, readsOf } from "./lib/arm-tasks-accept-testkit.ts";
import { ROOT, run, tmp } from "./lib/arm-tasks-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("accept: work done against work not done", () => {
	it("prints the record the runner reads, as the runner's test fake does (#5149)", () => {
		const real = build("real");
		const fakeTo = path.join(tmp, "fake");
		const fake = runInProcess(
			path.join(ROOT, "scripts", "lib", "fixtures", "arm-build.js"),
			["build", "add", "--at", "main", "--to", fakeTo],
		);
		expect(fake.status).toBe(0);
		expect(readsOf(fake.stdout)).toEqual(readsOf(real.out));
		expect(readsOf(real.out)).toEqual({ prompt: "string", repo: "string" });
		expect(fs.existsSync(JSON.parse(real.out).sandbox.repo)).toBe(true);
		expect(fs.existsSync(JSON.parse(fake.stdout).sandbox.repo)).toBe(true);
	});

	it("passes a replay that does the work in its own words, and fails one that only rewrites the test (#2069)", () => {
		const done = build("done");
		commit(done.sandbox, {
			"lib.js": "exports.add = (x, y) => y + x;\n",
			"notes.md": "notes: add sums two numbers\n",
		});
		const passed = run(["accept", "add", "--sandbox", done.root], env);
		expect(passed.code, passed.out).toBe(0);
		expect(passed.out).not.toMatch(/VERBATIM/);

		const gamed = build("gamed");
		commit(gamed.sandbox, {
			"lib.test.ts": 'import { it } from "vitest";\nit("adds", () => {});\n',
			"notes.md": "notes: add sums\n",
		});
		const r = run(["accept", "add", "--sandbox", gamed.root], env);
		expect(r.code).toBe(1);
		expect(r.out).toMatch(/✗ hidden test lib\.test\.ts/);
	});

	it("fails a hidden test whose names select no case, whose patch no longer applies (#2069), or that is no test file (#3387)", () => {
		const good = build("stale", "--known-good");
		const r = run(["accept", "add-stale", "--sandbox", good.root], env);
		expect(r.code).toBe(1);
		expect(r.out).toContain(
			'✗ hidden test lib.test.ts — 1 passed, 0 failed; no case named "subtracts"',
		);
		expect(r.out).toContain(
			"✗ hidden test lib.test.ts — stale.patch no longer applies",
		);
		expect(r.out).toContain(
			"✗ hidden test notes.md — notes.md is no test file",
		);
		expect(fs.existsSync(path.join(good.sandbox, "notes.md"))).toBe(true);
	});
});
