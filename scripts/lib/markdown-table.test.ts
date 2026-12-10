// @vitest-environment node

import { describe, expect, it } from "vitest";
import { escapeTableCell, tableRowCells } from "./markdown-table.mts";

describe("tableRowCells", () => {
	it("reads a plain row's cells, trimmed, outer pipes dropped", () => {
		expect(tableRowCells("| a | `b` | c |")).toEqual(["a", "`b`", "c"]);
	});

	it("keeps an escaped pipe inside its cell, unescaped, against the plain row above (#7399 (rows split on every pipe))", () => {
		expect(tableRowCells("| a | `Bash\\|Read` | c |")).toEqual([
			"a",
			"`Bash|Read`",
			"c",
		]);
	});

	it("reads an escaped backslash before a pipe as the cell's end", () => {
		expect(tableRowCells("| a\\\\ | b |")).toEqual(["a\\", "b"]);
	});

	it("keeps a backslash that escapes nothing", () => {
		expect(tableRowCells("| a\\b | c |")).toEqual(["a\\b", "c"]);
	});

	it("keeps empty cells", () => {
		expect(tableRowCells("| a |  | |")).toEqual(["a", "", ""]);
	});

	it("reads a row with no outer pipes", () => {
		expect(tableRowCells("a | b\\|c | d")).toEqual(["a", "b|c", "d"]);
	});

	it("inverts escapeTableCell", () => {
		const cells = ["x|y", "back\\", "\\|", "plain"];
		expect(
			tableRowCells(`| ${cells.map(escapeTableCell).join(" | ")} |`),
		).toEqual(cells);
	});
});
