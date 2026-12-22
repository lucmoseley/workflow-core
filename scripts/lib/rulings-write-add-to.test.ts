import { describe, expect, it } from "vitest";
import { buildEntry, type Row } from "./rulings-testkit.ts";
import { NO_RESERVE, planWrite } from "./rulings-write.mts";

const plan = (rows: Row[], ids: string[], isAnswered = true) => {
	const register = rows.map((r) => `${JSON.stringify(r)}\n`).join("");
	return planWrite(
		{ register, keys: "{}", retired: "" },
		{
			retire: {
				ids,
				as: "superseded",
				addTo: "R2",
				byFounder: () => isAnswered,
				isDelegated: () => false,
			},
		},
		12,
		NO_RESERVE,
	);
};

describe("adding superseded ids to an entry in force (#8445)", () => {
	it("keeps the ids it named before and its place in the register", () => {
		const w = plan(
			[
				buildEntry("R1"),
				buildEntry("R2", { supersedes: ["R9"] }),
				buildEntry("R3"),
				buildEntry("R4"),
			],
			["R1", "R3"],
		);
		if ("faults" in w) throw new Error(w.faults.join("\n"));
		expect(
			w.texts.register
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l)),
		).toEqual([
			buildEntry("R2", { supersedes: ["R9", "R1", "R3"] }),
			buildEntry("R4"),
		]);
		expect(w.ids).toEqual([]);
		expect(w.retired.map((r) => [r.old.id, r.successor.id])).toEqual([
			["R1", "R2"],
			["R3", "R2"],
		]);
	});

	it.each([
		[
			"the entry is not in force",
			[buildEntry("R1")],
			"R1",
			"R2 is not in force",
		],
		[
			"the entry would end itself",
			[buildEntry("R2")],
			"R2",
			"R2 cannot supersede itself",
		],
		[
			"the ruling was made after the answer",
			[buildEntry("R1", { date: "2026-12-02" }), buildEntry("R2")],
			"R1",
			"R1 was made on 2026-12-02, after R2 (2026-12-01)",
		],
		[
			"the id names nothing",
			[buildEntry("R2")],
			"R7",
			"R7 is neither in the register",
		],
	])("refuses where %s", (_n, rows, id, why) => {
		expect(plan(rows, [id])).toEqual({
			faults: [expect.stringContaining(why)],
		});
	});

	it("refuses a binding entry no answer of his backs", () => {
		expect(plan([buildEntry("R1"), buildEntry("R2")], ["R1"], false)).toEqual({
			faults: [expect.stringContaining("no answer of the founder's")],
		});
	});
});
