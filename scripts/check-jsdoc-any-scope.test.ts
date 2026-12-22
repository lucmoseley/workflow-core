// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildFunction,
	commitAll,
	gate,
	git,
	put,
	root,
	runIn,
	TSCONFIG,
} from "./lib/jsdoc-any-testkit.ts";

describe("its scope, the root tsconfig's include (#6267)", () => {
	it("counts a .js the include covers wherever it lives, and none it leaves out", async () => {
		put("tsconfig.json", '{ "include": ["src"], "exclude": ["src/vendor"] }\n');
		put("src/a.js", buildFunction("@param {any} a"));
		put("src/vendor/b.js", buildFunction("@param {any} a"));
		put("scripts/c.js", buildFunction("@param {any} a"));
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("src/a.js:1");
		expect(r.out).toContain("Write `unknown` and narrow it before use");
		expect(r.out).not.toContain("src/vendor/b.js");
		expect(r.out).not.toContain("scripts/c.js");
	});

	it("reads the staged tsconfig, not the working copy", async () => {
		put("tsconfig.json", '{ "include": ["src"] }\n');
		put("src/a.js", buildFunction("@param {any} a"));
		git("add", "-A");
		put("tsconfig.json", TSCONFIG);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("src/a.js:1");
	});

	it("counts a tsconfig absent from the index as absent, not the working copy's", async () => {
		git("rm", "-q", "--cached", "tsconfig.json");
		put("scripts/one.js", buildFunction("@param {any} a"));
		git("add", "scripts/one.js");

		const r = await gate();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`did not run: there is no tsconfig.json at ${root}`,
		);
	});

	it("is BROKEN where --head names no revision", async () => {
		const r = await runIn(["--against", "HEAD", "--head", "no-such-rev"]);

		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"--head no-such-rev names no revision git can read: pass a commit, branch or tag that resolves",
		);
	});

	it("reads an extends package under node_modules from disk", async () => {
		put(
			"node_modules/@fixture/base/tsconfig.json",
			'{ "compilerOptions": { "checkJs": true } }\n',
		);
		put(
			"tsconfig.json",
			'{ "extends": "@fixture/base", "include": ["scripts/**/*.js"] }\n',
		);
		put("scripts/lib/added.js", buildFunction("@param {any} a"));
		git("add", "tsconfig.json", "scripts/lib/added.js");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/lib/added.js:1");
	});

	it("reads an extends target outside the work tree from disk", async () => {
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-base-"));
		try {
			fs.writeFileSync(
				path.join(outside, "base.json"),
				'{ "compilerOptions": { "checkJs": true } }\n',
			);
			put(
				"tsconfig.json",
				`{ "extends": ${JSON.stringify(path.join(outside, "base.json"))}, "include": ["scripts/**/*.js"] }\n`,
			);
			put("scripts/lib/added.js", buildFunction("@param {any} a"));
			git("add", "-A");

			const r = await gate();

			expect(r.status).toBe(1);
			expect(r.out).toContain("scripts/lib/added.js:1");
		} finally {
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("lists tracked files only, under --root too", async () => {
		put("scripts/tracked.js", buildFunction("@param {any} a"));
		commitAll();
		put("scripts/untracked.js", buildFunction("@param {any} a"));

		for (const args of [["--list"], ["--list", "--root", root]]) {
			const r = await runIn(args);
			expect(r.out).toContain("scripts/tracked.js:1");
			expect(r.out).not.toContain("scripts/untracked.js");
			expect(r.out).toContain("1 JSDoc `any` in 2 in-scope .js file(s).");
		}
	});

	it("says it did not run and why, at WARN, where the root has no tsconfig.json", async () => {
		git("rm", "-q", "tsconfig.json");
		put("scripts/one.js", buildFunction("@param {any} a"));
		git("add", "-A");

		for (const args of [["--against", "HEAD"], ["--list"]]) {
			const r = await runIn(args);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				`did not run: there is no tsconfig.json at ${root}`,
			);
			expect(r.out).toContain("WARN:");
		}
	});
});
