import { describe, expect, it } from "vitest";
import { parseRegister } from "./rulings.mts";
import { renderRows, scriptStage } from "./rulings-cut.mts";
import {
	mergeRetiredText,
	parseRetired,
	retireVanished,
} from "./rulings-retired.mts";
import { buildEntry } from "./rulings-testkit.ts";
import { type Draft, nextNumber, planWrite } from "./rulings-write.mts";

const draft = (statement: string): Draft => {
	const { id: _, ...rest } = buildEntry("R0-1", {
		statement,
		governs: ["a.md"],
	});
	return rest as unknown as Draft;
};

const jsonl = (rows: object[]) => renderRows(rows as Record<string, unknown>[]);

describe("retired rulings ids (#8365)", () => {
	it("mints above a watermark that names an id the register has lost", () => {
		const reg = parseRegister(jsonl([buildEntry("R7822-2")]), "{}");
		expect(nextNumber(reg, parseRetired('{"7822": 5}'), 7822)).toBe(6);
		expect(nextNumber(reg, {}, 7822)).toBe(3);
	});

	it("marks the first id of a chain a second supersession deletes", () => {
		const before = jsonl([buildEntry("R200-1", { supersedes: ["R100-1"] })]);
		const w = planWrite(
			{ register: before, keys: "{}\n", retired: "" },
			{
				drafts: [draft("the successor")],
				retire: {
					ids: ["R200-1"],
					as: "superseded",
					byFounder: () => true,
					isDelegated: () => false,
				},
			},
			300,
			(next) => next,
		);
		if ("faults" in w) throw new Error(w.faults.join("\n"));
		expect(parseRetired(w.texts.retired)).toEqual({ "100": 1 });
		expect(w.texts.register).toContain('"supersedes":["R200-1"]');
	});

	it("marks a merged twin's id when the cut drops it", () => {
		const before = jsonl([
			buildEntry("R5-1", { statement: "same" }),
			buildEntry("R5-2", { statement: "same" }),
		]);
		const after = renderRows(scriptStage(before).rows);
		expect(parseRetired(retireVanished("", before, after))).toEqual({
			"5": 2,
		});
	});

	it("leaves the text alone where no id vanished", () => {
		const text = jsonl([buildEntry("R5-1")]);
		expect(retireVanished('{"5": 9}', text, text)).toBe('{"5": 9}');
	});

	it("merges two branches' marks by the higher number per ticket", () => {
		expect(
			parseRetired(
				mergeRetiredText("{}", '{"1": 2, "3": 1}', '{"1": 5, "4": 1}') ?? "",
			),
		).toEqual({ "1": 5, "3": 1, "4": 1 });
	});
});
