// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	changeLine2,
	commit,
	disableAbove,
	expectHeld,
	expectLanded,
	expectRuleAppended,
	git,
	landHostConfig,
	MONEY,
	mutationHoldFixture,
	readRuns,
	report,
	SEED,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — the disable comment (#1909)", () => {
	it.each([
		"// Stryker disable next-line all",
		"// Stryker disable next-line ConditionalExpression:",
		"// Stryker disable next-line all:   ",
		"/* Stryker disable next-line all: */",
		"// Stryker disable StringLiteral,ObjectLiteral",
		"/* Stryker disable next-line all */ const x = a ? b : c;",
		"/* Stryker disable all */ const t = { a: 1 };",
	])("refuses an added %j, naming its line, and runs nothing", (comment) => {
		disableAbove(comment);
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("stating no reason");
		expect(r.stderr).toContain("Say after a colon why");
		const printed = /^(\/\/.*|\/\*.*?\*\/)/.exec(comment)?.[1].trim();
		expect(r.stderr).toContain(`  lib/money.js:2  ${printed}`);
		expectRuleAppended(r);
		expect(readRuns()).toEqual([]);
	});

	it.each([
		[
			"a directive on its own line inside a block comment",
			"/*\nStryker disable next-line all\n*/",
			"/* Stryker disable next-line all */",
			3,
		],
		[
			"a line comment after a string holding //",
			'const u = "https://x"; // Stryker disable all',
			"// Stryker disable all",
			2,
		],
		[
			"a line comment after a string holding /*",
			'const s = "/*"; // Stryker disable next-line all',
			"// Stryker disable next-line all",
			2,
		],
	])(
		"refuses %s, as Babel's parser reads it (#2366)",
		(_, comment, printed, line) => {
			disableAbove(comment);
			const r = commit([MONEY]);
			expectHeld(r);
			expect(r.stderr).toContain(`  lib/money.js:${line}  ${printed}\n`);
			expect(readRuns()).toEqual([]);
		},
	);

	it.each([
		"/* Stryker disable next-line all: an unreachable guard */ // Stryker disable all",
		"/* Stryker disable all */ // Stryker disable next-line all: an unreachable guard",
	])(
		"refuses a line where any directive is unreasoned, naming it once: %j",
		(comment) => {
			disableAbove(comment);
			const r = commit([MONEY]);
			expectHeld(r);
			expect(r.stderr).toContain("stating no reason");
			expect(r.stderr.match(/ {2}lib\/money\.js:2 {2}/g)).toHaveLength(1);
		},
	);

	it.each([
		["lib/Widget.vue", 'setup lang="ts"', "const n: number = 1;"],
		["lib/Widget.vue", 'lang="tsx"', "const n = <b>{1 as number}</b>;"],
		["lib/page.html", 'type="text/typescript"', "const n: number = 1;"],
		["lib/Widget.svelte", 'lang="ts"', "const n: number = 1;"],
	])(
		"refuses an unreasoned directive in %s's <script %s> block, on its own line",
		(widget, attrs, code) => {
			write(
				widget,
				`<template>\n  <p>{{ "// Stryker disable all" }}</p>\n</template>\n<script ${attrs}>\n${code}\n// Stryker disable next-line all\nexport const m = n > 0;\n</script>\n`,
			);
			git("add", widget);
			const r = commit([widget]);
			expectHeld(r);
			expect(r.stderr).toContain(
				`  ${widget}:6  // Stryker disable next-line all\n`,
			);
			expect(r.stderr).not.toContain(`${widget}:2`);
			expect(r.stderr).not.toContain("could not read");
		},
	);

	it.each(['src="./a.js"', 'type="text/x-template"'])(
		"reads no <script %s> block, which Stryker does not parse",
		(attrs) => {
			const widget = "lib/Widget.vue";
			write(
				widget,
				`<script ${attrs}>\n// Stryker disable next-line all\nconst n: number = 1;\n</script>\n`,
			);
			git("add", widget);
			report([]);
			const r = commit([widget]);
			expect(r.status).toBe(0);
			expect(r.stderr).not.toContain("stating no reason");
			expect(r.stderr).not.toContain("could not read");
		},
	);

	it.each([
		"// Stryker disable next-line ConditionalExpression: the 100 tier is unreachable from checkout",
		"/* Stryker disable next-line all: an unreachable guard */",
	])("passes the same comment with a reason: %j", (comment) => {
		disableAbove(comment);
		report([{ line: 3, status: "Ignored" }]);
		expectLanded(commit([MONEY]));
		expect(readRuns()[0].config).toMatchObject({
			mutate: ["lib/money.js:2-2"],
		});
	});

	it.each([
		"//   Stryker disable next-line all",
		"/**\n   * Stryker disable next-line all\n   */",
		'const u = "// Stryker disable all";',
	])("refuses no comment Stryker reads as no directive: %j", (comment) => {
		disableAbove(comment);
		report([]);
		expectLanded(commit([MONEY]));
	});

	it("honours a reasoned region disable over a message table, judging the mutants Stryker ignores inside it", () => {
		write(
			MONEY,
			`${SEED}// Stryker disable StringLiteral,ObjectLiteral: display text only\nexport const MESSAGES = {\n  over: "Over the limit",\n  under: "Under the limit",\n};\n// Stryker restore StringLiteral,ObjectLiteral\n`,
		);
		report([
			{ line: 9, status: "Ignored", mutatorName: "ObjectLiteral" },
			{ line: 10, status: "Ignored", mutatorName: "StringLiteral" },
			{ line: 11, status: "Ignored", mutatorName: "StringLiteral" },
		]);
		const r = commit([MONEY]);
		expectLanded(r);
		expect(r.stderr).not.toContain("stating no reason");
		expect(readRuns()[0].config).toMatchObject({
			mutate: ["lib/money.js:8-13"],
		});
	});

	it("ships no mutator exclusion with the core, and passes the host's own as written", () => {
		changeLine2();
		report([]);
		expectLanded(commit([MONEY]));
		expect(readRuns()[0].config).not.toHaveProperty("mutator");
		write(
			"stryker.config.json",
			JSON.stringify({
				testRunner: "vitest",
				mutator: { excludedMutations: ["Regex"] },
			}),
		);
		landHostConfig();
		write(MONEY, SEED.replace("amount * 0.2", "amount * 0.25"));
		const r = commit([MONEY]);
		expect(r.status).toBe(0);
		expect(readRuns()[1].config).toMatchObject({
			mutator: { excludedMutations: ["Regex"] },
		});
	});
});
