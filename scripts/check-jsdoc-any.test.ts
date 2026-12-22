// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildFunction,
	commitAll,
	gate,
	git,
	put,
	runIn,
} from "./lib/jsdoc-any-testkit.ts";

describe("check-jsdoc-any --against", () => {
	it("refuses every spelling of a JSDoc any added to a clean file, naming file, line, annotation and remedy", async () => {
		const forms: [string, string, string][] = [
			["bare", "@param {any} a", "@param {any}"],
			["array", "@param {any[]} a", "@param {any[]}"],
			[
				"record",
				"@param {Record<string, any>} a",
				"@param {Record<string, any>}",
			],
			["promise", "@returns {Promise<any>}", "@returns {Promise<any>}"],
			["star", "@param {*} a", "@param {*}"],
			["type", "@type {any}", "@type {any}"],
			["returns", "@returns {any}", "@returns {any}"],
		];
		for (const [name, doc] of forms)
			put(`scripts/lib/${name}.js`, buildFunction(doc));
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		for (const [name, , annotation] of forms)
			expect(r.out).toContain(`scripts/lib/${name}.js:1 \`${annotation}\``);
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it("passes an edit that adds none to a file already holding one", async () => {
		put("scripts/held.js", buildFunction("@param {any} a"));
		commitAll();
		put(
			"scripts/held.js",
			`${buildFunction("@param {any} a")}// a later line\n`,
		);
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});

	it("passes a held annotation moved to another line", async () => {
		put("scripts/held.js", buildFunction("@param {any} a"));
		commitAll();
		put("scripts/held.js", `\n\n${buildFunction("@param {any} a")}`);
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});

	it("refuses a reword that raises the file's count", async () => {
		put("scripts/held.js", buildFunction("@param {Record<string, any>} a"));
		commitAll();
		put("scripts/held.js", buildFunction("@param {Map<any, any>} a"));
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"scripts/held.js goes from 1 to 2 JSDoc `any`, adding scripts/held.js:1 `@param {Map<any, any>}` ×2.",
		);
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it("refuses a rise from N to N+1, naming only the added site, paired with the clean-file refusal above (#6178)", async () => {
		const held = `${buildFunction("@param {any} a", "f")}${buildFunction("@returns {*}", "g")}`;
		put("scripts/held.js", held);
		commitAll();
		put("scripts/held.js", `${held}${buildFunction("@param {any[]} a", "h")}`);
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"scripts/held.js goes from 2 to 3 JSDoc `any`, adding scripts/held.js:11 `@param {any[]}`.",
		);
		expect(r.out).not.toContain("scripts/held.js:1 `@param {any}`");
		expect(r.out).not.toContain("scripts/held.js:6 `@returns {*}`");
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it.each([
		["below", (held: string, added: string) => `${held}${added}`, 6],
		["above", (held: string, added: string) => `${added}${held}`, 1],
	] as const)(
		"names a repeat of a held annotation added %s it, not the held one (#6178)",
		async (_where, order, line) => {
			put("scripts/held.js", buildFunction("@param {any} a", "f"));
			commitAll();
			put(
				"scripts/held.js",
				order(
					buildFunction("@param {any} a", "f"),
					buildFunction("@param {any} a", "g"),
				),
			);
			git("add", "-A");

			const r = await gate();

			expect(r.status).toBe(1);
			expect(r.out).toContain(
				`goes from 1 to 2 JSDoc \`any\`, adding scripts/held.js:${line} \`@param {any}\`.`,
			);
			expect(r.out).toContain("Write `unknown` and narrow it before use");
		},
	);

	it("names an inline cast added above a held one, not the held one (#6178)", async () => {
		const cast = (name: string) =>
			`function ${name}(x) {\n\treturn /** @type {any} */ (x);\n}\n`;
		put("scripts/held.js", cast("f"));
		commitAll();
		put("scripts/held.js", `${cast("g")}${cast("f")}`);
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"goes from 1 to 2 JSDoc `any`, adding scripts/held.js:2 `@type {any}`.",
		);
		expect(r.out).not.toContain("scripts/held.js:5 `@type {any}`");
	});

	it("passes a merge whose every site one parent already holds (#6178)", async () => {
		const x = buildFunction("@param {any} a", "x");
		const y = buildFunction("@returns {*}", "y");
		const z = buildFunction("@param {any[]} a", "z");
		put("scripts/held.js", y);
		commitAll();
		git("checkout", "-qb", "topic");
		put("scripts/held.js", `${x}${y}`);
		commitAll();
		git("checkout", "-q", "main");
		put("scripts/held.js", `${y}${z}`);
		commitAll();
		git("checkout", "-q", "topic");
		git("merge", "-q", "--no-commit", "main");
		put("scripts/held.js", `${x}${y}${z}`);
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});

	it("names only the site neither parent of a merge holds (#6178)", async () => {
		const f = buildFunction("@param {any} a", "f");
		const g = buildFunction("@returns {*}", "g");
		const h = buildFunction("@param {any[]} a", "h");
		put("scripts/held.js", f);
		commitAll();
		git("checkout", "-qb", "topic");
		put("scripts/held.js", `${f}${h}`);
		commitAll();
		git("checkout", "-q", "main");
		put("scripts/held.js", `${g}${f}`);
		commitAll();
		git("checkout", "-q", "topic");
		git("merge", "-q", "--no-commit", "main");
		put("scripts/held.js", `${g}${f}${h}${buildFunction("@type {any}", "k")}`);
		git("add", "-A");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"goes from 2 to 4 JSDoc `any`, adding scripts/held.js:16 `@type {any}`.",
		);
		expect(r.out).not.toContain("scripts/held.js:1 `@returns {*}`");
		expect(r.out).not.toContain("scripts/held.js:11 `@param {any[]}`");
	});

	it("passes a .mts file and a test file, which it does not judge", async () => {
		put(
			"scripts/lib/typed.mts",
			"/** @param {any} a */\nexport const f = (a: unknown) => a;\n",
		);
		put("scripts/held.test.js", buildFunction("@param {any} a"));
		git("add", "-A");

		expect((await gate()).status).toBe(0);
	});
});

describe("check-jsdoc-any --list", () => {
	it("prints every finding and a total, and fails on them", async () => {
		put("scripts/one.js", buildFunction("@param {any} a"));
		commitAll();

		const r = await runIn(["--list"]);

		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/one.js:1 `@param {any}`");
		expect(r.out).toContain("1 JSDoc `any` in 2 in-scope .js file(s).");
	});

	it("reports them at WARN and exits 0 under --warn", async () => {
		put("scripts/one.js", buildFunction("@param {any} a"));
		put("scripts/two.js", buildFunction("@param {any} a\n * @returns {*}"));
		commitAll();

		const r = await runIn(["--list", "--warn"]);

		expect(r.status).toBe(0);
		expect(r.out).toContain("scripts/one.js:1 `@param {any}`");
		expect(r.out).toContain("scripts/two.js:2 `@returns {*}`");
		expect(r.out).toContain("3 JSDoc `any` in 3 in-scope .js file(s).");
		expect(r.out).toContain("WARN:");
	});
});
