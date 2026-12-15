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
		buildEntry("R50-1", {
			wordsKind: "accepted-option",
			source:
				"acme/widgets#50 Q1 (A), https://github.com/acme/widgets/issues/50#issuecomment-1",
		}),
		buildDelegated("R50-2", {
			source: "https://github.com/acme/widgets/issues/50#issuecomment-2",
		}),
		buildEntry("R60-1", { source: "acme/widgets#60 Q1 (B)" }),
		buildEntry("R60-2", {
			wordsKind: "accepted-option",
			source: "acme/widgets#60 Q2 (A)",
		}),
		buildEntry("R60-3", {
			wordsKind: "accepted-option",
			source: "acme/widgets#60 Q12 (A)",
		}),
		buildEntry("R80-1", {
			source: "acme/widgets#80 Q1 (A) and Q2, https://x/1",
		}),
		buildEntry("R80-2", {
			wordsKind: "accepted-option",
			source:
				"acme/widgets#80 Q2 (A), https://github.com/acme/widgets/issues/80#q3",
		}),
		buildEntry("R90-1", {
			wordsKind: "accepted-option",
			source: "acme/widgets#90 Q1 (A)",
			status: "superseded",
			supersededBy: "R70-1",
		}),
		buildDelegated("R95-1", {
			source: "https://github.com/acme/widgets/issues/95#issuecomment-9",
		}),
		buildEntry("R70-1", {
			wordsKind: "founder-prose",
			source: "acme/widgets#70 Q1",
		}),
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

describe("a ruling cited by the issue it was ruled on", () => {
	it.each([
		"The extra set crosses limit 4, or #50's no-glute rule.",
		"Settled by #50: no session runs past 50 minutes.",
		"Inside Luc's limits (#50).",
		"| G2 | 2: crosses limit #50 |",
		"Settled by ruling #50.",
	])("refuses %j when every entry ruled there is accepted advice", (text) => {
		const out = refusal(text);
		expect(out).toContain("R50-1, R50-2");
		expect(out).toContain("traced to");
	});

	it("refuses an issue holding his words beside accepted advice, asking for the entry's id", () => {
		const out = refusal("It crosses his limit (#60).");
		expect(out).toContain("his words (R60-1)");
		expect(out).toContain("accepted advice (R60-2, R60-3)");
		expect(out).toContain("cite that entry by its id");
	});

	it("refuses a question whose own entry is accepted advice, though the sentence names his words from another question", () => {
		expect(refusal("Settled by #60 Q2, R60-1.")).toContain("#60 Q2 —");
	});

	it("reads every question a source names", () => {
		expect(refusal("Settled by #80 Q2.")).toContain(
			"his words (R80-1) sit beside accepted advice (R80-2)",
		);
	});

	it("judges a question no entry names on the issue's entries only where none names a question", () => {
		expect(refusal("Settled by #95 Q3.")).toContain("R95-1");
		expect(refusal("Settled by #50 Q7.")).toBeNull();
		expect(refusal("Settled by #60 Q9.")).toBeNull();
	});

	it("judges every question a citation lists", () => {
		expect(refusal("Settled by #60 Q1 and Q2.")).toContain(
			"his words (R60-1) sit beside accepted advice (R60-2)",
		);
	});

	it.each([
		"Settled by acme/widgets#50.",
		"Settled by widgets#50 Q1.",
		"Settled by #50 body-weight cap.",
	])("refuses %j", (text) => {
		expect(refusal(text)).toContain("R50-1");
	});

	it("judges #N Qk on that question's entries alone", () => {
		expect(refusal("Settled by #60 Q2 (A).")).toContain("#60 Q2 —");
		expect(refusal("Settled by #60 Q2 (A).")).not.toContain("R60-3");
		expect(refusal("Settled by #60 Q1 (B).")).toBeNull();
	});

	it.each([
		["an issue with no entry", "It crosses limit #99."],
		["an issue of his words alone", "Inside Luc's limits (#70)."],
		["an issue whose accepted entry is retired", "Settled by #90."],
		[
			"a mixed issue cited with its founder entry's id",
			"Settled by #60 Q1, R60-1.",
		],
		["an issue's body", "Luc's own limit, one product (#50 body line 3)."],
		[
			"an issue of a repo the register does not rule in",
			"Settled by other/repo#50.",
		],
		["a quoted phrase", 'The filter read "settled by #50" as proof.'],
		[
			"settles said of code (#8027's false fire; its R-id twin refuses)",
			"It settles only the rulings files (#50).",
		],
		[
			"a merge settled by an act (#8027's false fire; settled by ruling refuses)",
			"The conflict was settled by keeping #50's lines.",
		],
		["a sentence naming its trace", "Settled by #50, traced to Helms 2019."],
	])("passes %s", (_why, text) => {
		expect(refusal(text)).toBeNull();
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
			"a quoted phrase",
			'A plan-side "inside Luc\'s limits" counts once traced (R40-2).',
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
