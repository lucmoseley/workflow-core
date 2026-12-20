// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	changeTax,
	commit,
	commitCount,
	git,
	MONEY,
	mutationHoldFixture,
	readRuns,
	repo,
	report,
	SEED,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — the disable comment (#1909)", () => {
	const landRegion = (open: string, close: string) => {
		write(
			MONEY,
			SEED.replace(
				"export function fee",
				`${open}\nexport function fee`,
			).replace("export function tax", `${close}\nexport function tax`),
		);
		git("add", MONEY);
		git("commit", "-qm", "an old unreasoned region, landed unheld");
	};

	it.each([
		[
			"a restore of one mutator lifting no `all`",
			"// Stryker disable all",
			"// Stryker restore StringLiteral",
		],
		[
			"a restore lifting one of two mutators",
			"// Stryker disable StringLiteral,ObjectLiteral",
			"// Stryker restore ObjectLiteral",
		],
		[
			"a next-line restore",
			"// Stryker disable all",
			"// Stryker restore next-line all",
		],
	])(
		"refuses an old unreasoned region reaching a line the commit adds past %s (#2727)",
		(_, open, close) => {
			landRegion(open, close);
			write(MONEY, changeTax(fs.readFileSync(path.join(repo, MONEY), "utf8")));
			const r = commit([MONEY]);
			expect(r.status).toBe(1);
			expect(commitCount()).toBe(2);
			expect(r.stderr).toContain(`  lib/money.js:1  ${open}\n`);
			expect(readRuns()).toEqual([]);
		},
	);

	it("refuses an old unreasoned region the commit widens over a line it adds by deleting its restore (#2727)", () => {
		landRegion("// Stryker disable all", "// Stryker restore all");
		write(
			MONEY,
			changeTax(fs.readFileSync(path.join(repo, MONEY), "utf8")).replace(
				"// Stryker restore all\n",
				"",
			),
		);
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("  lib/money.js:1  // Stryker disable all\n");
	});

	it("refuses an old unreasoned region whose restore sits in code the commit leaves untouched (#2727)", () => {
		write(
			MONEY,
			`// Stryker disable all\n${SEED.replace("  return 0;", "  // Stryker restore all\n  return 0;")}`,
		);
		git("add", MONEY);
		git("commit", "-qm", "an old unreasoned region, landed unheld");
		write(MONEY, changeTax(fs.readFileSync(path.join(repo, MONEY), "utf8")));
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("  lib/money.js:1  // Stryker disable all\n");
	});

	it("charges no old unreasoned region inside code the commit leaves untouched (#2727)", () => {
		write(
			MONEY,
			SEED.replace("  return 0;", "  // Stryker disable all\n  return 0;"),
		);
		git("add", MONEY);
		git("commit", "-qm", "an old unreasoned region, landed unheld");
		write(MONEY, changeTax(fs.readFileSync(path.join(repo, MONEY), "utf8")));
		report([]);
		const r = commit([MONEY]);
		expect(r.stderr).not.toContain("stating no reason");
		expect(r.status).toBe(0);
	});

	it("charges no old unreasoned region in one <script> block, read for a line added above it, for a line the commit adds in another (#2727)", () => {
		const widget = "lib/Widget.vue";
		write(
			widget,
			"<script>\n// Stryker disable all\nexport const a = 1 > 0;\n</script>\n<script setup>\nconst b = 2 > 1;\n</script>\n",
		);
		git("add", widget);
		git("commit", "-qm", "an old unreasoned region, landed unheld");
		write(
			widget,
			fs
				.readFileSync(path.join(repo, widget), "utf8")
				.replace("<script>\n", "<script>\nconst z = 0;\n")
				.replace("2 > 1", "2 >= 1"),
		);
		report([]);
		const r = commit([widget]);
		expect(r.stderr).not.toContain("stating no reason");
		expect(r.status).toBe(0);
	});

	it.each([
		["// Stryker disable all", "// Stryker restore all"],
		[
			"// Stryker disable StringLiteral,ObjectLiteral",
			"// Stryker restore ObjectLiteral, StringLiteral",
		],
	])(
		"charges no old unreasoned region %j its restore closes above the lines the commit adds",
		(open, close) => {
			landRegion(open, close);
			write(MONEY, changeTax(fs.readFileSync(path.join(repo, MONEY), "utf8")));
			report([]);
			const r = commit([MONEY]);
			expect(r.stderr).not.toContain("stating no reason");
			expect(r.status).toBe(0);
			expect(commitCount()).toBe(3);
		},
	);
});
