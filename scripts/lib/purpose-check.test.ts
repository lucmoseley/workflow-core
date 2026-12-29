// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import { readJsonl } from "./jsonl.js";
import { buildAimsLine, parsePurposeRows } from "./purpose-check.mts";

const buildRow = (states: Record<string, string> = {}) => ({
	date: "2027-03-29",
	issue: 9000,
	aims: ["fast", "right", "cheap", "light"].map((aim) => ({
		aim,
		state: states[aim] ?? "on track",
		figure: `${aim} figure`,
	})),
});
const buildLine = (...rows: unknown[]) =>
	buildAimsLine(parsePurposeRows(rows, "rows"));

describe("the quarterly check of the four aims (#8654)", () => {
	it("names each slipping aim of the newest run with its figure", () => {
		expect(
			buildLine(
				buildRow({ cheap: "slipping" }),
				buildRow({
					fast: "slipping",
					right: "not measured",
					light: "slipping",
				}),
			),
		).toBe(
			"Slipping in the quarter to 2027-03-29 (#9000): fast: fast figure; light: light figure.",
		);
	});

	it("says nothing where the newest run has no slipping aim, or none ran", () => {
		expect(
			buildLine(
				buildRow({ fast: "slipping" }),
				buildRow({ right: "not measured" }),
			),
		).toBeNull();
		expect(buildLine()).toBeNull();
	});

	it("refuses a run that leaves an aim out or misspells a state", () => {
		const row = buildRow();
		expect(() =>
			parsePurposeRows([{ ...row, aims: row.aims.slice(1) }], "rows"),
		).toThrow("rows: row 0: no reading for fast");
		expect(() =>
			parsePurposeRows([buildRow({ fast: "slips" })], "rows"),
		).toThrow("rows: row 0: state");
	});

	it("reads the committed record", () => {
		const file = path.resolve(__dirname, "../../docs/data/purpose-check.jsonl");
		expect(
			parsePurposeRows(readJsonl(file)?.rows, file).length,
		).toBeGreaterThan(0);
	});
});
