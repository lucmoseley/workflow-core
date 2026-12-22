// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawned } from "./lib/check-in-process-testkit.ts";
import {
	buildFunction,
	buildOutcome,
	gate,
	git,
	hooks,
	put,
	root,
	SCRIPT,
} from "./lib/jsdoc-any-testkit.ts";
import { copyRequireClosure } from "./lib/require-closure-testkit.ts";

describe("typescript's load (#6254)", () => {
	const typescriptLoaded = (probeDir: string) => {
		const probe = path.join(probeDir, "probe.cjs");
		const out = path.join(probeDir, "loaded");
		fs.writeFileSync(
			probe,
			`process.on("exit", () => require("node:fs").appendFileSync(${JSON.stringify(out)}, Object.keys(require("node:module")._cache).some((k) => /[\\\\/]typescript[\\\\/]lib[\\\\/]typescript\\.js$/.test(k)) ? "loaded\\n" : "unloaded\\n"));\n`,
		);
		vi.stubEnv("NODE_OPTIONS", `--require ${probe}`);
		const r = buildOutcome(spawned(SCRIPT, ["--against", "HEAD"], root));
		const lines = fs.readFileSync(out, "utf8");
		fs.rmSync(out);
		return { ...r, loaded: lines.split("\n").includes("loaded") };
	};

	it("is skipped when no touched JSDoc holds any or *, and made when one does", () => {
		put(
			"scripts/plain.js",
			`${buildFunction("@param {string} a")}/**\n * Many lines.\n * @returns {number}\n */\nfunction g() {\n\treturn 1;\n}\n// {any}\n/* @type {any} */\nconst any = g();\n`,
		);
		git("add", "-A");
		const plain = typescriptLoaded(hooks);
		expect(plain.status, plain.out).toBe(0);
		expect(plain.loaded).toBe(false);

		put("scripts/plain.js", buildFunction("@param {any} a"));
		git("add", "-A");
		const held = typescriptLoaded(hooks);
		expect(held.status).toBe(1);
		expect(held.loaded).toBe(true);
	});

	it("refuses a JSDoc any behind a `/**` that opens no comment, one spelt with an escape, and a * after a line-ending {", async () => {
		put(
			"scripts/glob.js",
			'const g = "src/**";\nconst y = a */** @type {any} */ (b);\nmodule.exports = { g, y };\n',
		);
		put("scripts/escaped.js", buildFunction("@param {\\u0061ny} a"));
		put("scripts/margin.js", buildFunction("@param {\n *   string\n * } a"));
		put(
			"scripts/nbsp.js",
			buildFunction("@param {\u00a0\n *   string\n * } a"),
		);
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/glob.js:2");
		expect(r.out).toContain("scripts/escaped.js:1");
		expect(r.out).toContain("scripts/margin.js:2");
		expect(r.out).toContain("scripts/nbsp.js:2");
	});
});

describe("the shipped copy, in an adopter with no typescript", () => {
	let cache: string;
	beforeAll(() => {
		cache = fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-plugin-"));
		copyRequireClosure(cache, path.resolve(__dirname, ".."), [
			"scripts/check-jsdoc-any.mts",
		]);
	});
	afterAll(() => fs.rmSync(cache, { recursive: true, force: true }));

	it("says once that it did not run and why, at WARN, and exits 0", async () => {
		put("scripts/one.js", buildFunction("@param {any} a"));
		git("add", "-A");

		const r = buildOutcome(
			spawned(
				path.join(cache, "scripts", "check-jsdoc-any.mts"),
				["--against", "HEAD"],
				root,
			),
		);

		expect(r.status).toBe(0);
		expect(
			r.out.split(`did not run: typescript is not installed in ${root}`),
		).toHaveLength(2);
		expect(r.out).toContain("WARN: 1 run(s) skipped");
	});
});
