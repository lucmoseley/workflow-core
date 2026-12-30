// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./precommit-gate-testkit.ts";
import {
	parseRouteRows,
	pythonRouteKind,
	ROUTE_DOC,
	routesPythonTests,
} from "./python-routes.js";
import { routeTable } from "./route-table-testkit.ts";

const rowsOf = (routes: Record<string, string>) =>
	parseRouteRows(routeTable(routes)).rows;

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

	it("routes this repo's pytest files to test and its scripts to program", () => {
		const { rows: own } = parseRouteRows(
			fs.readFileSync(path.join(ROOT, ROUTE_DOC), "utf8"),
		);
		expect(pythonRouteKind(own, "scripts/conftest.py")).toBe("test");
		expect(pythonRouteKind(own, "scripts/swallowed_errors.py")).toBe("program");
	});
});

describe("routesPythonTests", () => {
	it("asks only test rows whose glob can reach a Python file", () => {
		expect(routesPythonTests(routeTable({ "**/test_*.py": "test" }))).toBe(
			true,
		);
		expect(routesPythonTests(routeTable({ "**/*.test.ts": "test" }))).toBe(
			false,
		);
		expect(routesPythonTests(routeTable({ "**/*.py": "program" }))).toBe(false);
	});
});
