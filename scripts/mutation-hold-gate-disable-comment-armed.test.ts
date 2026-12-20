// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	changeTax,
	commit,
	commitCount,
	disableAbove,
	git,
	MONEY,
	mutationHoldFixture,
	readLog,
	readRuns,
	repo,
	report,
	SEED,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — the disable comment (#1909)", () => {
	it("charges no directive already in a block comment the commit adds a line to below its directive", () => {
		write(
			MONEY,
			SEED.replace(
				"  if (amount > 100)",
				"  /*\nStryker disable next-line all\n  */\n  if (amount > 100)",
			),
		);
		git("add", MONEY);
		git("commit", "-qm", "an old unreasoned comment, landed unheld");
		write(
			MONEY,
			fs
				.readFileSync(path.join(repo, MONEY), "utf8")
				.replace("  */", "  a note\n  */"),
		);
		report([]);
		const before = commitCount();
		const r = commit([MONEY]);
		expect(r.stderr).not.toContain("stating no reason");
		expect(r.status).toBe(0);
		expect(commitCount()).toBe(before + 1);
	});

	it("refuses an old note the commit arms as a directive by editing the comment's opening line, naming its line (#2573)", () => {
		write(
			MONEY,
			SEED.replace(
				"  if (amount > 100)",
				"  /* note\nStryker disable all\n  */\n  if (amount > 100)",
			),
		);
		git("add", MONEY);
		git("commit", "-qm", "a note, no directive, landed unheld");
		write(
			MONEY,
			fs
				.readFileSync(path.join(repo, MONEY), "utf8")
				.replace("  /* note", "  /*"),
		);
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).toContain("  lib/money.js:3  /* Stryker disable all */\n");
		expect(readRuns()).toEqual([]);
	});

	it("refuses an old directive the commit arms by editing its enclosing block comment's delimiters, naming its line (#2624)", () => {
		write(
			MONEY,
			SEED.replace(
				"  if (amount > 100)",
				"  /* outer\n  // Stryker disable all\n  */\n  if (amount > 100)",
			),
		);
		git("add", MONEY);
		git(
			"commit",
			"-qm",
			"commented-out code holding a directive, landed unheld",
		);
		write(
			MONEY,
			fs
				.readFileSync(path.join(repo, MONEY), "utf8")
				.replace("  /* outer", "  // outer")
				.replace("  */", "  // end"),
		);
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).toContain("  lib/money.js:3  // Stryker disable all\n");
		expect(readRuns()).toEqual([]);
	});

	it("refuses an old note the commit arms by deleting a line inside its comment, where it adds a line to the file, naming its line (#2624)", () => {
		write(
			MONEY,
			SEED.replace(
				"  if (amount > 100)",
				"  /*\n  a note\nStryker disable all\n  */\n  if (amount > 100)",
			),
		);
		git("add", MONEY);
		git("commit", "-qm", "a note, no directive, landed unheld");
		write(
			MONEY,
			fs
				.readFileSync(path.join(repo, MONEY), "utf8")
				.replace("  a note\n", "")
				.replace("amount * 0.2", "amount * 0.25"),
		);
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).toContain("  lib/money.js:3  /* Stryker disable all */\n");
		expect(readRuns()).toEqual([]);
	});

	const landOldDirective = (seed = SEED) => {
		write(
			MONEY,
			`// fees\n// in pence\n${seed.replace(
				"  if (amount > 100)",
				"  // Stryker disable next-line all\n  // spare\n  if (amount > 100)",
			)}`,
		);
		git("add", MONEY);
		git("commit", "-qm", "an old unreasoned comment, landed unheld");
	};

	it.each([
		["adding a line below it", changeTax],
		["adding a line above it, moving it down", (t: string) => `// rates\n${t}`],
		[
			"deleting a line above it, moving it up",
			(t: string) => changeTax(t.replace("// in pence\n", "")),
		],
		[
			"replacing a line above it with two",
			(t: string) => t.replace("// in pence\n", "// in\n// pence\n"),
		],
		[
			"deleting the line just below it",
			(t: string) => changeTax(t.replace("  // spare\n", "")),
		],
	])(
		"charges no disable comment the commit did not add, %s (#2624)",
		(_, edit) => {
			landOldDirective();
			write(MONEY, edit(fs.readFileSync(path.join(repo, MONEY), "utf8")));
			report([]);
			const r = commit([MONEY]);
			expect(r.stderr).not.toContain("stating no reason");
			expect(r.status).toBe(0);
			expect(commitCount()).toBe(3);
		},
	);

	it("charges no old directive in a file HEAD's copy of will not parse, saying so (#2624)", () => {
		landOldDirective(`${SEED}}}}\n`);
		write(
			MONEY,
			changeTax(fs.readFileSync(path.join(repo, MONEY), "utf8")).replace(
				"}}}\n",
				"",
			),
		);
		report([]);
		const r = commit([MONEY]);
		expect(r.stderr).toContain("could not read lib/money.js at HEAD");
		expect(r.stderr).not.toContain("stating no reason");
		expect(r.status).toBe(0);
		expect(commitCount()).toBe(3);
		expect(readLog()).toContain(
			"could not read a file at HEAD — an old disable comment the commit arms went unchecked lib/money.js: ",
		);
	});

	it("refuses an old note armed by editing its comment's opening line where HEAD's copy will not parse (#2727)", () => {
		write(
			MONEY,
			`${SEED.replace(
				"  if (amount > 100)",
				"  /* note\nStryker disable all\n  */\n  if (amount > 100)",
			)}}}}\n`,
		);
		git("add", MONEY);
		git("commit", "-qm", "a note in a file that will not parse, landed unheld");
		write(
			MONEY,
			fs
				.readFileSync(path.join(repo, MONEY), "utf8")
				.replace("  /* note", "  /*")
				.replace("}}}\n", ""),
		);
		const r = commit([MONEY]);
		expect(r.stderr).toContain("could not read lib/money.js at HEAD");
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).toContain("  lib/money.js:3  /* Stryker disable all */\n");
		expect(readRuns()).toEqual([]);
	});

	it("refuses an old next-line directive the commit adds a line directly under (#2727)", () => {
		disableAbove("// Stryker disable next-line all");
		git("add", MONEY);
		git("commit", "-qm", "an old unreasoned comment, landed unheld");
		write(
			MONEY,
			fs
				.readFileSync(path.join(repo, MONEY), "utf8")
				.replace(
					"all\n  if (amount > 100)",
					"all\n  const big = amount > 100;\n  if (amount > 100)",
				),
		);
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).toContain(
			"  lib/money.js:2  // Stryker disable next-line all\n",
		);
		expect(readRuns()).toEqual([]);
	});
});
