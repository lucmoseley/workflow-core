// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import {
	buildOutcome,
	gate,
	git,
	root,
	run,
	SCRIPT,
	seed,
	setUpModuleLoadsRepo,
	track,
} from "./lib/ts-module-loads-testkit.ts";

setUpModuleLoadsRepo();

describe("the gate, on a CommonJS program the range adds", () => {
	const program = "scripts/lib/x.js";
	const cjs = "module.exports = {};\n";
	const refusal = (rel: string) =>
		`${rel} is a \`${path.extname(rel)}\` program or library this range adds. A new program or library is \`.mts\` (§N1); a test kit, fake or fixture module is \`.ts\`.`;
	const keys = async () =>
		JSON.parse((await run("--against", "HEAD", "--json")).out).keys;
	const switchTable = (
		row: string,
		header = "| Rule | Change | Paths | Reason | Ticket |",
	) =>
		[
			"## Changes to the base",
			"",
			header,
			"|---|---|---|---|---|",
			row,
			"",
		].join("\n");
	const numbered = "| # | Base id | Operation | Scope | Reason | Ticket |";

	it("refuses an added .js library under scripts/, naming it under its own tag", async () => {
		seed({});
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(program));
		expect(await keys()).toEqual([`ADDED-COMMONJS\t${refusal(program)}`]);
	});

	it("refuses an added .cjs program under a skill's scripts/", async () => {
		const rel = ".claude/skills/s/scripts/x.cjs";
		seed({});
		track(rel, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(rel));
	});

	it("names an added .mjs program by its extension, as the .cjs refusal above names its own: #8267 (it called a .mjs file CommonJS)", async () => {
		const rel = "scripts/x.mjs";
		seed({});
		track(rel, "export {};\n");

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(`${rel} is a \`.mjs\` program or library`);
		expect(r.out).not.toContain("CommonJS");
	});

	it("passes an added .js under a fixtures/ directory", async () => {
		seed({});
		track("scripts/lib/fixtures/x.js", cjs);

		expect((await gate()).status).toBe(0);
	});

	it("passes an added .js in a vendored skill's scripts/", async () => {
		seed({});
		track(".agents/skills/x/scripts/x.js", cjs);

		expect((await gate()).status).toBe(0);
	});

	it("passes the core's own helper an adopter's skeleton commit adds, as the refused added .js library above is not: #8228 (new-repo's skeleton commit dropped at land)", async () => {
		seed({});
		track("scripts/lib/resolve-core.js", cjs);

		expect((await gate()).status).toBe(0);
	});

	it("passes a .js renamed to .mts", async () => {
		seed({ [program]: "const a = 1;\nconst b = 2;\nconst c = 3;\n" });
		git("mv", program, "scripts/lib/x.mts");

		expect((await gate()).status).toBe(0);
	});

	it("passes a .js moved unchanged", async () => {
		seed({ [program]: cjs });
		git("mv", program, "scripts/lib/y.js");

		expect((await gate()).status).toBe(0);
	});

	it("passes an added .ts kit", async () => {
		seed({});
		track("scripts/lib/wait-for.ts", "export const waitFor = 1;\n");

		expect((await gate()).status).toBe(0);
	});

	it("passes an edit to an existing .js", async () => {
		seed({ [program]: cjs });
		track(program, `${cjs}module.exports.a = 1;\n`);

		expect((await gate()).status).toBe(0);
	});

	it("passes a path a local changes-table row switches §N1 off for", async () => {
		seed({
			"docs/code-standards.md": switchTable(
				"| §N1 House (CommonJS) | off | `scripts/lib/*.js` | A stack it cannot fit | #1 |",
			),
		});
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"SKIP: this range changes no .ts file, and the local changes table switches §N1 off or excepts each program it adds.",
		);
	});

	it.each([
		["exception", "`scripts/lib/x.js`"],
		["switch-off", "`scripts/lib/*.js`"],
		["except paths", "`scripts/lib/*.js`"],
	])(
		"passes a path a numbered changes-table row's %s operation names in its Scope cell #8254 (it read only the Paths header and the word off)",
		async (operation, scope) => {
			seed({
				"docs/code-standards.md": switchTable(
					`| 1 | §N1 | ${operation} | ${scope} | A stack it cannot fit | #1 |`,
					numbered,
				),
			});
			track(program, cjs);

			expect((await gate()).status).toBe(0);
		},
	);

	it.each([
		[
			"| §N1 House (CommonJS) | off |  | A stack it cannot fit | #1 |",
			undefined,
		],
		[
			"| 1 | §N1 | switch-off | the whole repo | A stack it cannot fit | #1 |",
			numbered,
		],
	])(
		"passes every added program where a §N1 off row names no path, as the prose-path row below does not: #8267 (a whole-repo switch-off spared nothing) %s",
		async (row, header) => {
			seed({ "docs/code-standards.md": switchTable(row, header) });
			track(program, cjs);
			track(".claude/skills/s/scripts/x.cjs", cjs);

			expect((await gate()).status).toBe(0);
		},
	);

	it.each([
		[
			"a path in prose",
			"| §N1 House (CommonJS) | off | bot/wa/*.js | A stack it cannot fit | #295 |",
			undefined,
		],
		[
			"the clause in prose",
			"| 1 | §N1 | switch-off | the *House, Node programs only* clause | A stack it cannot fit | #1 |",
			numbered,
		],
	])(
		"refuses every added program and names the row at WARN where a §N1 off row's Scope holds %s, as the whole-repo off rows above do not: #8171 (the prose was silently judged)",
		async (_scope, row, header) => {
			seed({ "docs/code-standards.md": switchTable(row, header) });
			track(program, cjs);

			const r = await gate();

			expect(r.status).toBe(1);
			expect(r.out).toContain(refusal(program));
			expect(r.out).toContain(`WARN: read no path from the §N1 row \`${row}\``);
		},
	);

	it.each([
		[
			"a glob",
			"| §N1 | off | `scripts/lib/y.js` | A stack it cannot fit | #1 |",
		],
		["no glob", "| §N1 | off | bot/wa/*.js | A stack it cannot fit | #1 |"],
	])(
		"judges every added program and names the row at WARN where the table has no Paths or Scope column and the off row holds %s: #8171 (a missing column read as the whole repo)",
		async (_holds, row) => {
			seed({
				"docs/code-standards.md": switchTable(
					row,
					"| Rule | Change | Where | Reason | Ticket |",
				),
			});
			track(program, cjs);

			const r = await gate();

			expect(r.status).toBe(1);
			expect(r.out).toContain(refusal(program));
			expect(r.out).toContain(`WARN: read no path from the §N1 row \`${row}\``);
		},
	);

	it("judges every added program and names the row at WARN where a §N1 off row's Scope holds prose beside backticked code: #8171 (the code was read as a glob)", async () => {
		const row =
			"| 1 | §N1 | switch-off | the *House (CommonJS)* clause: a `check-*` program stays CommonJS | A stack it cannot fit | #1 |";
		seed({ "docs/code-standards.md": switchTable(row, numbered) });
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(`WARN: read no path from the §N1 row \`${row}\``);
	});

	it.each([
		[
			"a change word it does not read",
			"| 1 | §N1 | switched off | `scripts/**` | A stack it cannot fit | #1 |",
		],
		[
			"off in its Reason, not its Operation",
			"| 1 | §N1 | keep | — | off | #1 |",
		],
	])(
		"judges every added program and names the row at WARN where a §N1 row holds %s: #8171 (the row was dropped unnamed, or read off from any cell)",
		async (_holds, row) => {
			seed({ "docs/code-standards.md": switchTable(row, numbered) });
			track(program, cjs);

			const r = await gate();

			expect(r.status).toBe(1);
			expect(r.out).toContain(
				`WARN: read no change from the §N1 row \`${row}\` in docs/code-standards.md: its Change or Operation cell (any cell, in a table with neither) reads none of`,
			);
		},
	);

	it.each([
		"`scripts/lib/*.js`.",
		"`scripts/lib/*.js` or `bot/*.js`",
		"`bot/*.js`<br>`scripts/lib/*.js`",
	])(
		"passes a path a §N1 exception row's Scope names as %s, as the prose Scope above does not: #8171 (punctuation beside a glob read as prose)",
		async (scope) => {
			seed({
				"docs/code-standards.md": switchTable(
					`| 1 | §N1 | exception | ${scope} | A stack it cannot fit | #1 |`,
					numbered,
				),
			});
			track(program, cjs);

			expect((await gate()).status).toBe(0);
		},
	);

	it("refuses every added program where only another row's Reason names §N1, as a §N1 off row does not: #8171 (§N1 in any cell made the row §N1's)", async () => {
		seed({
			"docs/code-standards.md": switchTable(
				"| 5 | §N4 | switch-off | — | the programs already follow §N1 | #1 |",
				numbered,
			),
		});
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(program));
	});

	it("judges every added program and names the row at WARN where a §N1 off row stops short of its Scope cell: #8171 (a missing cell read as the whole repo)", async () => {
		seed({
			"docs/code-standards.md": switchTable("| 1 | §N1 | off |", numbered),
		});
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"WARN: read no path from the §N1 row `| 1 | §N1 | off |`",
		);
	});

	it("refuses a path a §N1 exception row names no glob for, as the whole-repo off rows above do not: #8267 (an exception naming no glob spared the whole repo)", async () => {
		seed({
			"docs/code-standards.md": switchTable(
				"| 1 | §N1 | exception | the bot's worker | A stack it cannot fit | #1 |",
				numbered,
			),
		});
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(program));
	});

	it("reads the switch from the staged tree, not an unstaged edit to the local file, as the staged row above is read: #8267 (it read the working tree)", async () => {
		seed({});
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "docs", "code-standards.md"),
			switchTable(
				"| §N1 House (CommonJS) | off | `scripts/lib/*.js` | A stack it cannot fit | #1 |",
			),
		);
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(program));
	});

	it("reads the switch from the --head commit, not the working tree: #8267 (it read the working tree)", async () => {
		seed({});
		track(
			"docs/code-standards.md",
			switchTable(
				"| §N1 House (CommonJS) | off | `scripts/lib/*.js` | A stack it cannot fit | #1 |",
			),
		);
		track(program, cjs);
		git("commit", "-qm", "switch");
		git("rm", "-q", "docs/code-standards.md");

		const r = await run("--against", "HEAD~1", "--head", "HEAD");

		expect(r.status).toBe(0);
	});

	it("refuses a path a §N1 row outside the changes table names, as the paired pass above does not", async () => {
		seed({
			"docs/code-standards.md": [
				"## Primitives",
				"",
				"| Job | Paths | Rule | Change |",
				"|---|---|---|---|",
				"| Loading | `scripts/lib/*.js` | §N1 | off |",
				"",
			].join("\n"),
		});
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(program));
	});

	it("reads the switch from the linked worktree it runs in, not the main checkout: #8228 (hostRoot() read the main checkout's table)", async () => {
		seed({});
		const wt = path.join(root, ".wt");
		git("worktree", "add", "-q", "--detach", wt);
		const add = (rel: string, body: string) => {
			fs.mkdirSync(path.join(wt, path.dirname(rel)), { recursive: true });
			fs.writeFileSync(path.join(wt, rel), body);
			execFileSync("git", ["add", "--", rel], { cwd: wt, stdio: "pipe" });
		};
		add(
			"docs/code-standards.md",
			switchTable(
				"| §N1 House (CommonJS) | off | `scripts/lib/*.js` | A stack it cannot fit | #1 |",
			),
		);
		add(program, cjs);
		vi.stubEnv("CLAUDE_PROJECT_DIR", wt);

		const r = buildOutcome(await inProcess(SCRIPT, ["--against", "HEAD"], wt));

		expect(r.status).toBe(0);
	});

	it("refuses that path where the local changes table has no §N1 row", async () => {
		seed({
			"docs/code-standards.md": switchTable(
				"| §N6 House (`writeFd`) | off | `scripts/lib/*.js` | A stack it cannot fit | #1 |",
			),
		});
		track(program, cjs);

		const r = await gate();

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(program));
	});

	it("judges every added program with one WARN where the local file is unreadable", async () => {
		seed({});
		track("docs/code-standards.md/x", "x\n");
		track(program, cjs);
		git("commit", "-qm", "a directory where the local file goes");

		const r = await run("--against", "HEAD~1", "--head", "HEAD");

		expect(r.status).toBe(1);
		expect(r.out).toContain(refusal(program));
		expect(r.out.match(/WARN: read no §N1 change/g)).toHaveLength(1);
	});

	it("skips a range that adds no program and changes no .ts, without loading TypeScript", async () => {
		seed({ "docs/a.md": "a\n" });
		track("docs/a.md", "b\n");

		const r = await gate();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"SKIP: this range changes no .ts file and adds no .js, .cjs or .mjs program of its own.",
		);
	});
});
