// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	declared,
	fixture,
	GATES,
	run,
} from "./lib/precommit-declared-testkit.ts";

describe.each(Object.keys(GATES) as (keyof typeof GATES)[])(
	"the pre-commit %s gate",
	(name) => {
		it("exits 0 with its one skip line, running nothing, where the command is undeclared", () => {
			const { code, out, ran } = run(fixture({}), GATES[name]);
			expect(code).toBe(0);
			expect(ran(name)).toBe(false);
			expect(out).toBe(
				`SKIP: commands.${name} is undeclared in .claude/workflow-core.json\n`,
			);
		});

		it("runs where the command is declared", () => {
			const { code, out, ran } = run(
				fixture({ commands: { [name]: declared[name] } }),
				GATES[name],
			);
			expect(code).toBe(0);
			expect(ran(name)).toBe(true);
			expect(out).not.toContain("SKIP:");
		});

		it("refuses the commit on a contract the reader does not read, as BROKEN naming the contract, and runs no command", () => {
			const { code, out, ran } = run(
				fixture({ contract: 9, commands: { [name]: declared[name] } }),
				GATES[name],
			);
			expect(code).toBe(1);
			expect(out).toMatch(/^BROKEN: .*declares contract 9/);
			expect(ran(name)).toBe(false);
		});
	},
);

it("fails the commit where the declared check_staged command fails", () => {
	const { code } = run(
		fixture({ commands: { check_staged: "exit 3" } }),
		GATES.check_staged,
	);
	expect(code).toBe(1);
});

it("skips the declared lint gate, saying so, where eslint is not on PATH", () => {
	const root = fixture({ commands: { lint: declared.lint } });
	const { code, out, ran } = run(
		root,
		GATES.lint,
		`${path.dirname(process.execPath)}:/usr/bin:/bin`,
	);
	expect(code).toBe(0);
	expect(out).toBe(
		"SKIP: commands.lint is declared, but eslint is not on PATH\n",
	);
	expect(ran("lint")).toBe(false);
});

it("refuses the commit where the declared test command is red, printing its output", () => {
	const { code, out } = run(
		fixture({ commands: { test: "echo 'not ok 1 - contract'; exit 1" } }),
		GATES.test,
	);
	expect(code).toBe(1);
	expect(out).toContain("not ok 1 - contract");
	expect(out).toContain("the declared test command is RED");
});
