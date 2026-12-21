// @vitest-environment node

import { beforeEach, describe, expect, it } from "vitest";
import {
	append,
	BOTH,
	CLOSE,
	COMBINABLE,
	closeLog,
	counter,
	dir,
	founder,
	GAP_ONLY,
	NEITHER,
	type Opt,
	OVERLAP_ONLY,
	REPRICED,
	readLogLines,
	round,
	seed,
	stop,
	TITLED,
	toolCallAt,
	UNMEASURED,
	withMarker,
	write,
} from "./lib/close-rivals-testkit.ts";
import { seenFrom } from "./lib/core-path-testkit.ts";
import { readJsonl } from "./lib/jsonl.js";
import {
	SESSION_MAX,
	SESSION_PREFIX,
	SHAPE_PREFIX,
} from "./lib/priced-options-limbs.js";
import {
	SHAPE_CAP,
	SHAPE_HELD_PASS,
	SHAPE_ONLY_PASS,
	SHAPE_TOO,
	STILL_WRONG,
} from "./lib/priced-options-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { LATER } from "./lib/transcript-testkit.ts";

const NONE_LIKELY = "so none is likely right";
const YES_NO = "yes/no";

const unknowable = (letter: string) =>
	`(${letter}) option ${letter}\nConfidence: unknowable — it turns on taste.`;

const CLOSE_TITLED =
	"❓ **Q1** — Which?\n\nRelation: rivals\n\n" +
	"(A) **Title** x\nConfidence: 55% (45% - 65%). why\n\n" +
	"(B) y\nConfidence: 45% (35% - 55%). why\n\n➡ (A).";

describe("which questions are close", () => {
	beforeEach(() => write(founder()));

	it.each([
		["overlap alone", OVERLAP_ONLY],
		["gap alone", GAP_ONLY],
		["both", BOTH],
	])("refuses a pair close by %s", (_name, opts) => {
		expect(stop(round(opts as Opt[]))).toContain(CLOSE);
	});

	it("passes a pair that is neither", () => {
		expect(stop(round(NEITHER))).toBe("");
	});

	it("counts a 25-point gap as close and a 26-point one as not", () => {
		expect(
			stop(
				round([
					["A", "62% (60% - 64%)"],
					["B", "37% (35% - 39%)"],
				]),
			),
		).toContain("25 points apart");
		const wider = stop(
			round(
				[
					["A", "63% (60% - 66%)"],
					["B", "37% (34% - 40%)"],
				],
				{ n: 2 },
			),
		);
		expect(wider).toContain("Q2: top option (A) 63% (60% - 66%)");
		expect(wider).not.toContain(CLOSE);
	});

	it("judges three rivals on the top two by headline figure", () => {
		const reason = stop(
			round([
				["A", "20% (15% - 25%)"],
				["B", "45% (40% - 50%)"],
				["C", "35% (30% - 40%)"],
			]),
		);
		expect(reason).toContain("(B) 45% (40% - 50%) against (C) 35% (30% - 40%)");
		expect(
			stop(
				round(
					[
						["A", "70% (65% - 75%)"],
						["B", "16% (10% - 20%)"],
						["C", "14% (10% - 18%)"],
					],
					{ n: 2 },
				),
			),
		).toBe("");
	});

	it("judges no pair in a combinable round", () => {
		expect(
			stop(
				round(
					[
						["A", "70% (50% - 90%)"],
						["B", "65% (45% - 85%)"],
					],
					{ relation: "independent, so any combination is takeable" },
				),
			),
		).toBe("");
	});

	it("leaves out an option declared unknowable, and passes a single remaining rival", () => {
		const m =
			"❓ **Q1** — Which?\n\nRelation: rivals for one slot\n\n" +
			"(A) option A\nConfidence: 70% (60% - 80%). why\n\n" +
			"(B) option B\nConfidence: unknowable — it turns on taste.\n\n➡ (A).";
		expect(stop(m)).toBe("");
	});
});

describe("a round whose top option is priced 65 or less (#2228, #2519)", () => {
	beforeEach(() => write(founder()));

	it.each([
		[
			"a 65/40 rival pair with bands apart",
			[
				["A", "65% (60% - 70%)"],
				["B", "40% (35% - 45%)"],
			],
			undefined,
			"both",
		],
		[
			"a three-way 65/20/15",
			[
				["A", "65% (60% - 70%)"],
				["B", "20% (15% - 25%)"],
				["C", "15% (10% - 20%)"],
			],
			undefined,
			"low-top",
		],
		[
			"a combinable round topped at 65",
			[
				["A", "65% (55% - 75%)"],
				["B", "30% (20% - 40%)"],
			],
			COMBINABLE,
			"low-top",
		],
		[
			"a yes/no at 65/35",
			[
				["A", "65% (60% - 70%)"],
				["B", "35% (30% - 40%)"],
			],
			YES_NO,
			"low-top",
		],
	])(
		"refuses %s once, then passes its next send",
		(_name, opts, relation, trigger) => {
			const sent = round(opts as Opt[], { relation });
			expect(stop(sent)).toContain(NONE_LIKELY);
			expect(stop(sent)).toBe("");
			expect(readLogLines()[0]).toEqual(
				expect.objectContaining({ kind: "refused", trigger }),
			);
		},
	);

	it.each([
		[
			"a 70/30 rival pair with bands apart",
			[
				["A", "70% (65% - 75%)"],
				["B", "30% (25% - 35%)"],
			],
			undefined,
		],
		[
			"a 75/25 rival pair with bands apart",
			[
				["A", "75% (70% - 80%)"],
				["B", "25% (20% - 30%)"],
			],
			undefined,
		],
		[
			"a combinable round topped at 70",
			[
				["A", "70% (60% - 80%)"],
				["B", "40% (30% - 50%)"],
			],
			COMBINABLE,
		],
	])("passes %s on first send", (_name, opts, relation) => {
		expect(stop(round(opts as Opt[], { relation }))).toBe("");
	});

	it("names the question, its top option with figure and band, and the 65 line", () => {
		const reason = stop(
			round(
				[
					["A", "65% (60% - 70%)"],
					["B", "20% (15% - 25%)"],
					["C", "15% (10% - 20%)"],
				],
				{ n: 2 },
			),
		);
		expect(reason).toContain(
			"Q2: top option (A) 65% (60% - 70%) — no option is priced above 65, so none is likely right. " +
				"What fact would make one option likely right, or show none is? Go and look for it.",
		);
		expect(reason).not.toContain(CLOSE);
		for (const test of [
			"the top option's band reaching down to the runner-up's",
			"25 points apart or fewer",
			"a top figure of 65 or less",
		])
			expect(reason).toContain(test);
	});

	it("gives a round both tests catch one refusal with one line naming both", () => {
		const reason = stop(round(BOTH));
		expect(reason.match(/^Q1: /gm)).toHaveLength(1);
		expect(reason).toMatch(
			/^Q1: .*could flip, and no option is priced above 65/m,
		);
		expect(counter(".close-rivals-nagged-")).toBe(1);
	});

	it("refuses a first send carrying a Checked: or Unmeasured: line", () => {
		for (const [n, extra] of [
			[1, "Checked: read the config; neither ships it"],
			[2, UNMEASURED],
		] as const)
			expect(
				stop(
					round(
						[
							["A", "60% (50% - 70%)"],
							["B", "30% (20% - 40%)"],
						],
						{ relation: COMBINABLE, extra, n },
					),
				),
			).toContain(NONE_LIKELY);
	});

	it("leaves an unknowable option out of the top figure", () => {
		const m =
			"❓ **Q1** — Which?\n\nRelation: rivals for one slot\n\n" +
			`${unknowable("A")}\n\n` +
			"(B) option B\nConfidence: 55% (45% - 65%). why\n\n➡ (B).";
		expect(stop(m)).toContain("Q1: top option (B) 55% (45% - 65%)");
	});

	it("leaves a block with no priced option unread", () => {
		const m =
			"❓ **Q1** — Which?\n\nRelation: rivals for one slot\n\n" +
			`${unknowable("A")}\n\n${unknowable("B")}\n\n➡ (A).`;
		expect(stop(m)).toBe("");
	});

	it("shares the close-rivals counter and cap, outside the session ceiling", () => {
		const lowTop = (n: number) =>
			round(
				[
					["A", "60% (50% - 70%)"],
					["B", "30% (20% - 40%)"],
				],
				{ relation: COMBINABLE, n },
			);
		expect(stop(round(BOTH))).toContain(CLOSE);
		for (const n of [2, 3]) expect(stop(lowTop(n))).toContain(NONE_LIKELY);
		expect(counter(".close-rivals-nagged-")).toBe(3);
		expect(counter(".priced-options-session-nagged-")).toBe(0);
		expect(stop(lowTop(4))).toBe("");
	});
});

describe("the refusal", () => {
	it("states the re-price rule in every close-rivals refusal", () => {
		write(founder());
		expect(stop(round(GAP_ONLY, { n: 2 }))).toContain(
			"Re-pricing is not a check",
		);
	});

	it("names the question, the pair, and states the whole rule", () => {
		write(founder());
		const reason = stop(round(BOTH));
		for (const part of [
			"A Stop guard refused this turn",
			"top two rivals sit close",
			"so the recommendation could flip",
			"Q1: (A) 55% (45% - 65%) against (B) 45% (35% - 55%)",
			"their bands overlap and their figures sit 10 points apart",
			"both apply",
			"narrowing the bands does not take a pair out of scope",
			"say what you ran and what it showed on a `Checked:` line",
			"why no cheap check reaches it on an `Unmeasured:` line",
			"so the recommendation could flip, and no option is priced above 65, so none is likely right",
			"What fact would make (B) beat (A), or make one option likely right? Go and look for it.",
			"whose top option is priced 65 or less",
			"rivals, yes/no or combinable: a top figure of 65 or less",
			"Name the fact that decides it, then look",
			"The line reports the look; it does not replace it",
			"judged later, in batch",
			"without a paid source",
			"`git`",
			"`gh` read",
			"throwaway script",
			"as far as any source you believe could answer it",
			'"are there further checks or research you can do"',
			"separates only rivals that are otherwise equal",
			"a search of precedent is no `Checked:` line on its own",
			"per use times how often and widely it repeats, against the cost of undoing the old way",
			"Merit wins once that look is done: only a gain small in total keeps the old way",
			"Every question a test catches is sent back once, whatever its `Checked:` or `Unmeasured:` line, so the line does not clear it",
			"the corrected question passes on its next send if no test still catches it",
			"Still caught, it passes only once each rung of the research ladder",
			"Re-pricing is not a check",
			"RE-SEND ONLY THE CORRECTED QUESTION",
		])
			expect(reason).toContain(part);
	});

	it("prints the house-decision rule for the look's stop, not a call or token budget (#1705)", () => {
		write(founder());
		const reason = stop(round(BOTH));
		const rule = seenFrom(dir, () => readRuleText("house-decision"));
		expect(reason.replace(/\s+/g, " ")).toContain(rule.replace(/\s+/g, " "));
		expect(reason).not.toMatch(/10 tool calls|10k output tokens/);
	});

	it("rides in the one combined block with a shape defect", () => {
		write(founder());
		const reason = stop(`${TITLED}\n\n${round(BOTH, { n: 2 })}`);
		expect(reason).toContain("bold or titled name");
		expect(reason).toContain("Q2: (A) 55% (45% - 65%)");
		expect(reason.match(/A Stop guard refused this turn/g)).toHaveLength(1);
	});
});

describe("where it runs", () => {
	it.each([false, true])("behaves identically with job=%s", (job) => {
		write(founder());
		expect(stop(withMarker(round(BOTH)), { job })).toContain(CLOSE);
		expect(
			stop(
				withMarker(
					round(BOTH, {
						extra:
							"Unmeasured: the founder's taste, because nothing measures it",
					}),
				),
				{ job },
			),
		).toBe("");
	});
});

describe("a misshapen close question, held on its shape only where the shape limb is silent (#1742)", () => {
	it("names the shape fault in the close refusal, past the spent ceiling", () => {
		write(founder());
		seed(SESSION_PREFIX, SESSION_MAX);
		const reason = stop(CLOSE_TITLED);
		expect(reason).toContain(CLOSE);
		expect(reason).toContain(SHAPE_TOO);
		expect(reason).toContain("bold or titled name");
		expect(reason).toContain(SHAPE_HELD_PASS);
	});

	it("refuses the unchanged second send on its shape, and passes it fixed", () => {
		write(founder());
		seed(SESSION_PREFIX, SESSION_MAX);
		expect(stop(CLOSE_TITLED)).toContain(CLOSE);
		append(toolCallAt(Date.now() + LATER));
		const reason = stop(CLOSE_TITLED);
		expect(reason).toContain(STILL_WRONG);
		expect(reason).toContain(SHAPE_ONLY_PASS);
		expect(reason).not.toContain(CLOSE);
		expect(reason).not.toContain(readRuleText("house-decision"));
		expect(counter(".close-rivals-nagged-")).toBe(2);
		expect(readJsonl(closeLog(dir))?.rows.at(-1)).toEqual(
			expect.objectContaining({
				round: "1",
				kind: "refused-misshapen",
				slot: 2,
			}),
		);
		expect(stop(round(BOTH))).toBe("");
	});

	it("holds the shape where the shape limb's own cap is spent and the ceiling is not", () => {
		write(founder());
		seed(SHAPE_PREFIX, SHAPE_CAP);
		expect(stop(CLOSE_TITLED)).toContain(SHAPE_TOO);
		expect(stop(CLOSE_TITLED)).toContain(STILL_WRONG);
	});

	it("names the shape fault in a re-price refusal too", () => {
		write(founder());
		seed(SESSION_PREFIX, SESSION_MAX);
		stop(CLOSE_TITLED);
		const reason = stop(
			CLOSE_TITLED.replace("55% (45% - 65%)", "60% (50% - 70%)"),
		);
		expect(reason).toContain(REPRICED);
		expect(reason).toContain(SHAPE_TOO);
	});

	it("names the misshapen re-send beside a close question in one refusal", () => {
		write(founder());
		seed(SESSION_PREFIX, SESSION_MAX);
		stop(CLOSE_TITLED);
		append(toolCallAt(Date.now() + LATER));
		const reason = stop(`${CLOSE_TITLED}\n\n${round(BOTH, { n: 2 })}`);
		expect(reason).toContain("or re-sends one still misshapen");
		expect(reason).toContain(STILL_WRONG);
		expect(reason).toContain(`Q2: ${"(A) 55% (45% - 65%)"}`);
		expect(reason).toContain(SHAPE_HELD_PASS);
	});

	it("names no shape fault where the shape limb speaks", () => {
		write(founder());
		const first = stop(CLOSE_TITLED);
		expect(first).toContain(CLOSE);
		expect(first).toContain("bold or titled name");
		expect(first).not.toContain(SHAPE_TOO);
		const second = stop(CLOSE_TITLED);
		expect(second).toContain("bold or titled name");
		expect(second).not.toContain(STILL_WRONG);
		expect(counter(".close-rivals-nagged-")).toBe(1);
		expect(counter(SHAPE_PREFIX)).toBe(2);
	});
});
