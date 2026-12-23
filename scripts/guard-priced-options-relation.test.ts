// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	GOOD,
	LIKELY_TOP,
	priced,
} from "./lib/priced-options-guard-testkit.ts";
import {
	pricedOptionsSandbox,
	run,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";
import { buildBashCall } from "./lib/transcript-testkit.ts";

pricedOptionsSandbox();

describe("the relation between the options (mantahostels#1037)", () => {
	const noRelation = GOOD.split("\n")
		.filter((l) => !l.startsWith("Relation:"))
		.join("\n");

	it("blocks a round that states no relation between its options", () => {
		const reason = run(transcriptWith(noRelation))?.reason ?? "";
		expect(reason).toContain("Q1: it states no relation between its options");
	});

	it("leaves a single-option round alone, there being no relation to state", () => {
		const text = `❓ **Q1** - **Expiry**: Ship the twelve-month expiry?

(A) Yes
Confidence: ${priced(LIKELY_TOP)}. Matches the season.

➡️ (A).`;
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).not.toContain("states no relation");
	});

	it.each(["rivals", "rivals.", "rivals — one expiry date can be shipped."])(
		"accepts `Relation: %s`",
		(relation) => {
			const text = noRelation.replace(
				"➡️ (A).",
				`Relation: ${relation}\n\n➡️ (A).`,
			);
			expect(run(transcriptWith(text))).toBeNull();
		},
	);

	it("accepts `**Relation:** combinable`", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"**Relation:** combinable\n\n➡️ (A) and (B) together.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it.each([
		"",
		" see the discussion above.",
		" mutually exclusive.",
		" independent.",
		" (A) and (B) can both be taken.",
		" (C) combines with either; (A) and (B) are rivals.",
	])("refuses `Relation:%s`, naming the two words it reads", (relation) => {
		const text = noRelation.replace("➡️ (A).", `Relation:${relation}\n\n➡️ (A).`);
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("`Relation: rivals`");
		expect(reason).toContain("`Relation: combinable`");
	});

	it("does not read a relation line from the next question's block", () => {
		const text = `${noRelation}\n\n❓ **Q2** - **Owner**: who?\n\n(A) Me\nConfidence: ${priced(LIKELY_TOP)}. I have the context.\n\n(B) You\nConfidence: 25% (15% - 35%). You have the access.\n\nRelation: rivals.\nBlocked: only you hold the deploy token.\nRecurrence: none — searched closed issues for the deploy token.\n\n➡️ (A).`;
		const search = buildBashCall(
			"gh search issues --state closed 'deploy token'",
			"t-search",
			{ timestamp: "2026-11-26T11:00:00Z" },
		);
		const reason = run(transcriptWith(text, [search]))?.reason ?? "";
		expect(reason).toContain("Q1: it states no relation");
		expect(reason).not.toContain("Q2:");
	});
});

describe("rivals' figures are one probability split (#38)", () => {
	const round = (
		a: number,
		b: number,
		relation: string,
	) => `❓ **Q1** - **Expiry period**: How long should a reward code stay redeemable?

(A) Twelve months from issue
Confidence: ${a}% (${a - 8}% - ${a + 8}%). Matches the booking season most members return in.

(B) No expiry at all
Confidence: ${b}% (${b - 8}% - ${b + 8}%). Simplest to explain, but leaves an open liability.

Relation: ${relation}

➡️ (A).`;

	it("blocks rivals whose figures do not sum to 100, naming the sum they reach", () => {
		const reason =
			run(transcriptWith(round(72, 20, "rivals — one expiry rule.")))?.reason ??
			"";
		expect(reason).toContain(
			"declares the options rivals, but their figures sum to 92%",
		);
	});

	it("blocks an over-100 split, quoting the sum", () => {
		const reason = run(transcriptWith(round(70, 40, "rivals.")))?.reason ?? "";
		expect(reason).toContain("sum to 110%");
	});

	it("allows rivals summing to 100, and within five of it", () => {
		expect(
			run(
				transcriptWith(
					round(LIKELY_TOP, 100 - LIKELY_TOP, "rivals — one expiry rule."),
				),
			),
		).toBeNull();
		expect(
			run(
				transcriptWith(
					round(LIKELY_TOP, 96 - LIKELY_TOP, "rivals — one expiry rule."),
				),
			),
		).toBeNull();
	});

	it("does not sum options declared combinable", () => {
		expect(
			run(transcriptWith(round(LIKELY_TOP, 60, "combinable."))),
		).toBeNull();
	});

	it("does not sum where an option is declared unknowable", () => {
		const text = round(LIKELY_TOP, 10, "rivals — one expiry rule.").replace(
			"Confidence: 10% (2% - 18%). Simplest to explain, but leaves an open liability.",
			"Confidence: unknowable — no member data on expiry yet.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});
});
