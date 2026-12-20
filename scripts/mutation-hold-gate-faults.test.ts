// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildGitRefusesEnv,
	changeLine2,
	commit,
	expectHeld,
	expectLanded,
	MONEY,
	mutationHoldFixture,
	readLog,
	report,
	stubDir,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — its own faults", () => {
	const faults: [
		string,
		() => { paths: string[]; extra?: Record<string, string> },
		string,
	][] = [
		[
			"a report that will not parse",
			() => {
				fs.writeFileSync(path.join(stubDir, "report.json"), "{not json");
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a Stryker exiting 0 with no report",
			() => {
				fs.writeFileSync(path.join(stubDir, "no-report"), "");
				return { paths: [MONEY] };
			},
			"found no Stryker JSON report",
		],
		[
			"a status it cannot classify",
			() => ({ paths: [MONEY] }),
			"could not classify a mutant's status",
		],
		[
			"a survivor located past the end of its source (#2078)",
			() => {
				report([{ line: 2, status: "Survived" }], { source: "one line" });
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a survivor located past the end of its line (#2078)",
			() => {
				report([{ line: 2, col: 1, endCol: 500, status: "Survived" }]);
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a survivor with no start column (#2250)",
			() => {
				report([{ line: 2, col: null, status: "Survived" }]);
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a survivor at column 0 (#2250)",
			() => {
				report([{ line: 2, col: 0, status: "Survived" }]);
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a survivor ending at column 0 (#2250)",
			() => {
				report([{ line: 2, endCol: 0, status: "Survived" }]);
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a survivor ending where it starts, on one line (#2318)",
			() => {
				report([{ line: 2, col: 10, endCol: 10, status: "Survived" }]);
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a survivor ending on a line before its start (#2318)",
			() => {
				report([{ line: 2, endLine: 1, status: "Survived" }]);
				return { paths: [MONEY] };
			},
			"could not parse Stryker's JSON report",
		],
		[
			"a config that will not read",
			() => {
				write(".claude/workflow-core.json", "{nope");
				return { paths: [MONEY, ".claude/workflow-core.json"] };
			},
			"could not read .claude/workflow-core.json",
		],
		[
			"git that will not answer",
			() => ({ paths: [MONEY], extra: buildGitRefusesEnv() }),
			"could not list the staged paths",
		],
		[
			"no throwaway worktree",
			() => {
				write(".claude/worktrees", "");
				return { paths: [MONEY] };
			},
			"could not make a throwaway worktree",
		],
	];
	it("refuses an in-range survivor, naming it, beside an out-of-range Killed mutant with no column (#2318)", () => {
		changeLine2();
		report([
			{ line: 2, status: "Survived" },
			{ line: 6, col: null, status: "Killed" },
		]);
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("lib/money.js:2:7 ");
		expect(r.stderr).not.toContain("NOT checked");
	});

	it.each(faults)(
		"fails open on %s, with one stderr line and a log record",
		(_, arrange, fault) => {
			changeLine2();
			report([{ line: 2, status: "Pending" }]);
			const { paths, extra } = arrange();
			const r = commit(paths, { extra });
			expectLanded(r);
			const lines = r.stderr
				.split("\n")
				.filter((l) => l.includes("NOT checked"));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain(fault);
			expect(readLog()).toContain(
				`${fault} — a commit went unchecked for a surviving mutant`,
			);
		},
	);
});
