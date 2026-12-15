// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { citedLimitRefusal } from "./cited-limits.mts";
import type { Register } from "./rulings.mts";
import {
	buildDelegated,
	buildEntry,
	buildRegister,
} from "./rulings-testkit.ts";

const REG = buildRegister(
	[
		buildEntry("R40-2", {
			wordsKind: "accepted-option",
			statement: "Sessions run about 50 minutes.",
		}),
		buildEntry("R40-3", { wordsKind: "founder-words" }),
		buildEntry("R40-4", { wordsKind: "founder-prose" }),
		buildEntry("R40-5", {
			wordsKind: "accepted-option",
			status: "superseded",
			supersededBy: "R40-3",
		}),
		buildEntry("R2", { wordsKind: "accepted-option" }),
		buildDelegated("R40-6", { statement: "Rest timers run 90 s." }),
	],
	{},
);

const refusal = (text: string) => citedLimitRefusal(text, () => REG);

describe("an accepted-option entry cited as a limit or as settled", () => {
	it.each([
		"Inside Luc's limits (3 sessions of ~50 min, R40-2).",
		"The gap crosses limit R40-2, so it is recorded, not checked.",
		"Settled by R40-2: no session runs past 50 minutes.",
		"R40-2 settles the session length.",
		"It crosses his limit (R40-2).",
		"| L7 | plain wins | settled by R40-2 |",
		"|L7|settled by R40-2|",
		"His limit (R40-2) caps the session.",
		"That is the founder's limit, R40-2.",
	])("refuses %j, naming the entry and both ways past", (text) => {
		const out = refusal(text);
		expect(out).toContain("R40-2");
		expect(out).toContain("Sessions run about 50 minutes.");
		expect(out).toContain("traced to");
		expect(out).toContain("evidence");
	});

	it.each([
		["a retired entry", "Settled by R40-5.", "R40-5"],
		["a delegated entry", "Luc's limit R40-6 holds.", "Rest timers run 90 s."],
		[
			"his words named with no place",
			"It crosses a limit: his own words (R40-2).",
			"R40-2",
		],
		[
			"the bare word evidence",
			"Settled by R40-2, whatever the evidence.",
			"R40-2",
		],
	])("refuses %s", (_why, text, named) => {
		expect(refusal(text)).toContain(named);
	});

	it("names each offending entry once, across lines", () => {
		const out = refusal(
			"Luc's limit R40-2 holds.\nIt crosses limit R40-2 again.\nSettled by R2.",
		);
		expect(out?.match(/R40-2 —/g)).toHaveLength(1);
		expect(out).toContain("R2 —");
	});
});

describe("what passes", () => {
	it.each([
		["a founder-words entry", "Settled by R40-3."],
		["a founder-prose entry", "Inside Luc's limits (R40-4)."],
		["an id the register lacks", "Settled by R99-1."],
		["an id with no limit wording", "R40-2 sets sessions near 50 minutes."],
		[
			"a line naming its trace",
			'Luc\'s limit R40-2, traced to his words on #8 ("50 minutes, no more").',
		],
		[
			"a line calling it evidence",
			"R40-2 is evidence, not a limit he set: its reason was recovery time, which still holds.",
		],
		[
			"the issue's own Rulings: line",
			"Rulings: R40-2 departed — distinguished: settled elsewhere",
		],
		["a Keys: line", "Keys: settled-limits, R40-2"],
		["an inline code span", "The guard refuses `settled by R40-2`."],
		[
			"a fenced block",
			"Example:\n```\nSettled by R40-2.\n```\nThat is refused.",
		],
		["a round reference after an issue", "Settled on #33 R2 Q2."],
		["unsettled", "The point is unsettled, R40-2 says nothing."],
		["a round's bookkeeping", "Q3 is settled as R40-2."],
		[
			"another sentence of the line",
			"R40-2 sets the length. A repeat measure settles it.",
		],
		["a cell of an unspaced table row", "|R40-2|a measure settles it|"],
		[
			"another cell of a table row",
			"| L9 | R40-2 holds | a repeat measure settles it |",
		],
		[
			"a sentence quoting his own words",
			'It crosses a limit: Luc\'s own words on #8, "no more than 50" (R40-2).',
		],
	])("passes %s", (_why, text) => {
		expect(refusal(text)).toBeNull();
	});

	it("reads the register only when a line is a candidate", () => {
		const read = vi.fn((): Register => REG);
		expect(citedLimitRefusal("R40-2 sets the length.", read)).toBeNull();
		expect(citedLimitRefusal("Settled, with no id.", read)).toBeNull();
		expect(read).not.toHaveBeenCalled();
	});
});
