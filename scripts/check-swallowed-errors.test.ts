// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	linkedWorktree,
	registerTempCleanup,
	stagedRepo,
	type TempRepo,
} from "./lib/precommit-gate-harness.js";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import { buildRouteTable } from "./lib/route-table-testkit.ts";
import { writeHostConfig } from "./lib/ruff-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const temps = registerTempCleanup();
const CHECKER = path.join(ROOT, "scripts", "check-swallowed-errors.js");
const WAY_OUT =
	/raises, exits, or hands its error to `fail_open` from scripts\/lib\/fail_open\.py/;

const PY = "tools/fetch.py";
const DOC = "docs/code-standards.md";
const ROUTES = { "tools/test_*.py": "test", "tools/**/*.py": "program" };
const swallow = (fn = "fetch") =>
	`def ${fn}():\n    try:\n        return 1\n    except OSError:\n        return None\n`;
const REPORTED =
	"from fail_open import fail_open\ndef fetch():\n    try:\n        return 1\n    except OSError as e:\n        fail_open(e, 'none')\n        return None\n";

function repo(
	committed: Record<string, string>,
	staged: Record<string, string>,
	routes: Record<string, string> | null = ROUTES,
): TempRepo {
	const table: Record<string, string> =
		routes === null ? {} : { [DOC]: buildRouteTable(routes) };
	const r = stagedRepo(
		"swallowed-errors-",
		temps,
		{ ...table, ...committed },
		staged,
	);
	writeHostConfig(r.root, { tracker: "acme/widgets" });
	return r;
}

function check(r: TempRepo, args: string[] = []) {
	const run = runInProcess(CHECKER, args, {
		cwd: r.root,
		env: { ...process.env, CLAUDE_PROJECT_DIR: r.root },
	});
	return { code: run.status, output: `${run.stdout}${run.stderr}` };
}

describe("check-swallowed-errors in an adopter", () => {
	it("refuses a narrow except that swallows its error, naming it and the way out", () => {
		const { code, output } = check(repo({}, { [PY]: swallow() }));
		expect(output).toMatch(/tools\/fetch\.py: `except OSError` in fetch/);
		expect(output).toMatch(/tools\/fetch\.py:4/);
		expect(output).toMatch(WAY_OUT);
		expect(code).toBe(1);
	});

	it("passes one that hands its error to fail_open", () => {
		const { code, output } = check(repo({}, { [PY]: REPORTED }));
		expect(output).toMatch(/no swallow introduced across 1/);
		expect(code).toBe(0);
	});

	it("passes a swallow HEAD already had, moved down by an added line", () => {
		const r = repo({ [PY]: swallow() }, { [PY]: `import os\n${swallow()}` });
		const { code, output } = check(r);
		expect(output).toMatch(/no swallow introduced across 1/);
		expect(code).toBe(0);
	});

	it("charges a second swallow in a function that had one", () => {
		const twice = swallow().replace(
			"        return None\n",
			"        return None\n    try:\n        pass\n    except OSError:\n        pass\n",
		);
		const { code, output } = check(repo({ [PY]: swallow() }, { [PY]: twice }));
		expect(output).toMatch(/1 of these 2 were already in HEAD/);
		expect(output).toMatch(WAY_OUT);
		expect(code).toBe(1);
	});

	it("judges no path a declared row routes to test", () => {
		const { code, output } = check(
			repo({}, { "tools/test_fetch.py": swallow() }),
		);
		expect(output).toMatch(/no program-routed Python path to judge/);
		expect(code).toBe(0);
	});

	it("with no row, judges a shebang file outside test/ and nothing else, as base §0's default map does", () => {
		const shebang = `#!/usr/bin/env python3\n${swallow()}`;
		const r = repo(
			{},
			{ "a.py": swallow(), "bin/b.py": shebang, "test/c.py": shebang },
			null,
		);
		const { code, output } = check(r);
		expect(output).toMatch(/bin\/b\.py: `except OSError`/);
		expect(output).not.toMatch(/a\.py:|test\/c\.py/);
		expect(code).toBe(1);
	});

	it("with --all, charges every swallow in the worktree, HEAD's included", () => {
		const r = repo({ [PY]: swallow(), "tools/b.py": swallow("b") }, {});
		const { code, output } = check(r, ["--all"]);
		expect(output).toMatch(/FAIL: 2 swallow/);
		expect(output).toMatch(WAY_OUT);
		expect(code).toBe(1);
	});
});

describe("check-swallowed-errors by the route table (#8700)", () => {
	const script = swallow();
	const overlapping = {
		"tools/fetch.py": "library",
		"tools/**/*.py": "program",
	};

	it("refuses a script whose program row arrives in the same commit", () => {
		const r = repo({}, { [PY]: script, [DOC]: buildRouteTable(ROUTES) }, null);
		const { code, output } = check(r);
		expect(output).toMatch(/tools\/fetch\.py: `except OSError` in fetch/);
		expect(code).toBe(1);
	});

	it("takes the first matching row, so swapping two rows changes the verdict", () => {
		const first = check(repo({}, { [PY]: script }, overlapping));
		expect(first.output).toMatch(/no program-routed Python path to judge/);
		const swapped = Object.fromEntries(Object.entries(overlapping).reverse());
		expect(check(repo({}, { [PY]: script }, swapped)).code).toBe(1);
	});

	it("counts a kind Python does not carry as none, over a shebang", () => {
		const r = repo(
			{},
			{ [PY]: `#!/usr/bin/env python3\n${script}` },
			{
				"tools/*": "shell",
			},
		);
		expect(check(r).output).toMatch(/no program-routed Python path to judge/);
	});

	it("reads the staged table on a commit and the working tree's under --all", () => {
		const r = repo({}, { [PY]: script });
		fs.writeFileSync(
			path.join(r.root, DOC),
			buildRouteTable({ "tools/**/*.py": "library" }),
		);
		expect(check(r).code).toBe(1);
		expect(check(r, ["--all"]).output).toMatch(
			/no program-routed Python path to judge/,
		);
	});

	it.each([
		["no backticked glob", "| tools/fetch.py | library |"],
		["no kind cell", "| `tools/fetch.py` |"],
		["an empty kind cell", "| `tools/fetch.py` | |"],
	])("refuses a row with %s, naming its line", (_, row) => {
		const r = repo(
			{},
			{ [PY]: REPORTED, [DOC]: `${buildRouteTable(ROUTES)}${row}\n` },
			null,
		);
		const { code, output } = check(r);
		expect(output).toContain(`${DOC}:7: a route row`);
		expect(code).toBe(2);
	});
});

describe("check-swallowed-errors in a linked worktree (#5821)", () => {
	function linked() {
		const main = repo({}, {}, { "tools/**/*.py": "test" });
		const wt = linkedWorktree(main, temps);
		writeHostConfig(wt, { tracker: "acme/widgets" });
		fs.writeFileSync(path.join(wt, DOC), buildRouteTable(ROUTES));
		main.git("-C", wt, "add", "--", DOC);
		fs.mkdirSync(path.join(wt, "tools"));
		fs.writeFileSync(path.join(wt, PY), swallow());
		main.git("-C", wt, "add", "--", PY);
		return { main, wt };
	}

	it.each([
		["the worktree", (_main: string, wt: string) => wt],
		["the main checkout", (main: string) => main],
	])(
		"reads the route table from the worktree it checks, CLAUDE_PROJECT_DIR on %s",
		(_, project) => {
			const { main, wt } = linked();
			const run = runInProcess(CHECKER, [], {
				cwd: wt,
				env: { ...process.env, CLAUDE_PROJECT_DIR: project(main.root, wt) },
			});
			const output = `${run.stdout}${run.stderr}`;
			expect(output).toMatch(/tools\/fetch\.py: `except OSError` in fetch/);
			expect(output).toMatch(WAY_OUT);
			expect(run.status).toBe(1);
		},
	);
});
