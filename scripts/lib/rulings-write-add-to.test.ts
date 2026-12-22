import { describe, expect, it } from "vitest";
import { buildEntry, type Row } from "./rulings-testkit.ts";
import { planAddition } from "./rulings-write.mts";

const plan = (
	rows: Row[],
	ids: string[],
	isAnswered = true,
	recordedAt: Record<string, string> = {},
) =>
	planAddition(
		{
			register: rows.map((r) => `${JSON.stringify(r)}\n`).join(""),
			keys: "{}",
			retired: "",
		},
		{
			ids,
			as: "superseded",
			addTo: "R2",
			recordedAt: new Map(Object.entries(recordedAt)),
			byFounder: () => isAnswered,
			isDelegated: (id) => id === "R8",
		},
	);

const buildAnswer = (over: Row = {}) =>
	buildEntry("R2", { date: "2026-12-02", ...over });

describe("adding superseded ids to an entry in force (#8445)", () => {
	it("keeps the ids it named before and its place in the register", () => {
		const w = plan(
			[
				buildEntry("R1"),
				buildEntry("R3"),
				buildAnswer({ supersedes: ["R9"] }),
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
			buildAnswer({ supersedes: ["R9", "R1", "R3"] }),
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
			[buildAnswer()],
			"R2",
			"R2 cannot supersede itself",
		],
		[
			"the ruling was made on a later day",
			[buildEntry("R1", { date: "2026-12-03" }), buildAnswer()],
			"R1",
			"R1 (2026-12-03) was recorded after R2 (2026-12-02)",
		],
		[
			"the entry names the id already",
			[buildAnswer({ supersedes: ["R8"] })],
			"R8",
			"R2 names R8 in supersedes already",
		],
		[
			"the id names nothing",
			[buildAnswer()],
			"R7",
			"R7 is neither in the register",
		],
	])("refuses where %s", (_n, rows, id, why) => {
		expect(plan(rows, [id])).toEqual({
			faults: [expect.stringContaining(why)],
		});
	});

	it("refuses a binding entry no answer of his backs", () => {
		expect(plan([buildEntry("R1"), buildAnswer()], ["R1"], false)).toEqual({
			faults: [expect.stringContaining("only an answered round behind R2")],
		});
	});

	describe("where both are dated the same day", () => {
		const Times = { R1: "2026-12-02T09:00:00Z", R2: "2026-12-02T10:00:00Z" };
		const old = buildEntry("R1", { date: "2026-12-02" });

		it.each([
			["the old row first", [old, buildAnswer()]],
			["the old row landed last", [buildAnswer(), old]],
		])("adds the ruling the ledger times earlier, %s", (_n, rows) => {
			expect(plan(rows, ["R1"], true, Times)).toMatchObject({
				retired: [{ old: { id: "R1" } }],
			});
		});

		it("refuses the ruling the ledger times later, wherever its row landed", () => {
			const times = { R1: Times.R2, R2: Times.R1 };
			expect(plan([old, buildAnswer()], ["R1"], true, times)).toEqual({
				faults: [expect.stringContaining("R1 (2026-12-02) was recorded after")],
			});
		});

		it("refuses where the ledger does not time both, naming the way on", () => {
			expect(
				plan([old, buildAnswer()], ["R1"], true, { R2: Times.R2 }),
			).toEqual({
				faults: [
					expect.stringContaining(
						"as an entry of its own, with --supersedes R1",
					),
				],
			});
		});
	});
});
