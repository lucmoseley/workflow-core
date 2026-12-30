// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./precommit-gate-testkit.ts";
import {
	hasPythonTest,
	parseRouteRows,
	pythonRouteKind,
	ROUTE_DOC,
} from "./python-routes.js";
import { buildRouteTable } from "./route-table-testkit.ts";
import { pytestSiblings } from "./test-kind.mts";

const rowsOf = (routes: Record<string, string>) =>
	parseRouteRows(buildRouteTable(routes)).rows;

describe("parseRouteRows", () => {
	it("reads a row of several globs, its kind cell's first word the kind", () => {
		const text =
			"## Route rows\n\n| Path | Code kind |\n|---|---|\n| `a/*.py`, `b.py` | program: the lot |\n";
		expect(parseRouteRows(text)).toEqual({
			rows: [
				{ glob: "a/*.py", kind: "program", line: 5 },
				{ glob: "b.py", kind: "program", line: 5 },
			],
			unread: [],
		});
	});

	it("reads the table under a heading carrying more words", () => {
		const text = buildRouteTable({ "a.py": "program" }).replace(
			"## Route rows",
			"## Route rows and risk paths",
		);
		expect(parseRouteRows(text).rows).toHaveLength(1);
	});

	it.each([
		["below a blank line", "\n| `b.py` | program |\n", 7],
		["in a table with no separator", "", 3],
	])("reports a row %s as unread", (_, after, line) => {
		const table = buildRouteTable({ "a.py": "program" });
		const text = after ? `${table}${after}` : table.replace("|---|---|\n", "");
		expect(parseRouteRows(text).unread).toContain(line);
	});

	it("reads a separator with no closing pipe", () => {
		const text = buildRouteTable({ "a.py": "program" }).replace(
			"|---|---|",
			"|---|---",
		);
		expect(parseRouteRows(text).rows).toHaveLength(1);
	});

	it("reads no row from a document with no route table", () => {
		expect(parseRouteRows("# Code standards\n")).toEqual({
			rows: [],
			unread: [],
		});
	});
});

describe("pythonRouteKind", () => {
	const rows = rowsOf({
		"scripts/**/test_*.py": "test",
		"scripts/**/*.py": "program",
		"scripts/hooks/*": "hook module",
		"tools/": "tool configuration",
	});

	it("takes the first row that matches", () => {
		expect(pythonRouteKind(rows, "scripts/test_a.py")).toBe("test");
		expect(pythonRouteKind(rows, "scripts/b.py")).toBe("program");
		expect(pythonRouteKind(rows, "other/b.py")).toBeUndefined();
	});

	it("counts a kind Python does not carry as none", () => {
		expect(pythonRouteKind(rows, "scripts/hooks/a")).toBe("none");
		expect(pythonRouteKind(rows, "tools/a.py")).toBe("none");
	});

	it("routes each of pytest's default test names under scripts/ as a test, ahead of the program row (#3810)", () => {
		const { rows: own } = parseRouteRows(
			fs.readFileSync(path.join(ROOT, ROUTE_DOC), "utf8"),
		);
		for (const name of pytestSiblings("a"))
			for (const rel of [`scripts/${name}`, `scripts/lib/${name}`])
				expect(pythonRouteKind(own, rel)).toBe("test");
		expect(pythonRouteKind(own, "scripts/swallowed_errors.py")).toBe("program");
	});
});

describe("hasPythonTest", () => {
	it("asks what the table routes each Python file to", () => {
		const has = (glob: string, file: string) =>
			hasPythonTest(rowsOf({ [glob]: "test" }), [file]);
		expect(has("tests", "tests/test_a.py")).toBe(true);
		expect(has("**/*.test.*", "scripts/a.py")).toBe(false);
	});
});
