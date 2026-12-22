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

	it("accepts options declared independent, so combinable options need no contortion", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: independent — (A) and (B) touch different files and either, both or neither is takeable.\n\n➡️ (A) and (B) together.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts a mixed declaration naming both a conflict and a combination", () => {
		const text = `❓ **Q1** - **Selection**: Which improvements now?

(A) Order the tail by write-set size
Confidence: 62% (55% - 70%). The ordering is the part sessions get wrong.

(B) Replace the picker with a skill
Confidence: 55% (40% - 68%). #102 says either shape is cheaply reversible.

(C) Print the frontier count
Confidence: ${priced(LIKELY_TOP)}. One line, no dependency on the other two.

Relation: (C) is orthogonal to both; (A) and (B) conflict on where the ordering lives.

➡️ (A) and (C) together, (B) held.`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("still blocks a bare Relation: with nothing after it", () => {
		const text = noRelation.replace("➡️ (A).", "Relation:\n\n➡️ (A).");
		expect(run(transcriptWith(text))?.reason).toContain(
			"it states no relation between its options",
		);
	});

	it("takes a relation line on presence alone, contentless or not", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: see the discussion above.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts mantahostels#1505's cross-question reference", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: (B) is takeable under any Q1 answer, though under Q1 (D) it lands later.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("takes a three-option relation naming no option", () => {
		const text = `❓ **Q1** - **Selection**: Which improvements now?

(A) Order the tail by write-set size
Confidence: 62% (55% - 70%). The ordering is what sessions get wrong.

(B) Replace the picker with a skill
Confidence: 55% (40% - 68%). #102 says either shape is cheaply reversible.

(C) Print the frontier count
Confidence: ${priced(LIKELY_TOP)}. One line, no dependency on the other two.

Relation: these conflict.

**Why not (C):** a frontier count nobody reads is not worth the week.

➡️ (A).`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("lets two options declare a conflict without naming the pair, there being one pair", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: mutually exclusive — one expiry date can be shipped.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts the relations that are neither conflict nor independence (mantahostels#1037 review)", () => {
		for (const line of [
			"Relation: (A) and (B) can both be taken.",
			"Relation: (A) subsumes (B).",
			"Relation: (B) is only worth doing after (A) ships.",
			"Relation: (A) and (B) overlap on the digest step but neither blocks the other.",
		]) {
			const text = noRelation.replace("➡️ (A).", `${line}\n\n➡️ (A).`);
			expect(run(transcriptWith(text)), line).toBeNull();
		}
	});

	it("accepts a three-option conflict declared over all of them at once", () => {
		const text = `❓ **Q1** - **Selection**: Which improvement now?

(A) Order the tail by write-set size
Confidence: ${priced(LIKELY_TOP)}. The ordering is what sessions get wrong.

(B) Replace the picker with a skill
Confidence: ${priced(10)}. #102 says either shape is cheaply reversible.

(C) Print the frontier count
Confidence: ${priced(100 - LIKELY_TOP - 10)}. One line, no dependency on the other two.

Relation: all three are mutually exclusive — one of them ships this week.

**Why not (C):** a frontier count nobody reads is not worth the week.

➡️ (A).`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts a conflict declared over all of the options at once", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: all the options are mutually exclusive — one expiry date can be shipped.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("takes a relation line naming an option the question does not offer", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: (A) and (D) conflict on the expiry date.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("names the line it wants by its opening word", () => {
		const reason = run(transcriptWith(noRelation))?.reason ?? "";
		expect(reason).toContain("opening `Relation:`");
	});

	it("does not read a relation line from the next question's block", () => {
		const text = `${noRelation}\n\n❓ **Q2** - **Owner**: who?\n\n(A) Me\nConfidence: ${priced(LIKELY_TOP)}. I have the context.\n\n(B) You\nConfidence: 25% (15% - 35%). You have the access.\n\nRelation: (A) and (B) conflict on who holds the token.\nBlocked: only you hold the deploy token.\nRecurrence: none — searched closed issues for the deploy token.\n\n➡️ (A).`;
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

	it("blocks an over-100 split declared mutually exclusive, quoting the sum", () => {
		const reason =
			run(transcriptWith(round(70, 40, "mutually exclusive.")))?.reason ?? "";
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
			run(
				transcriptWith(
					round(LIKELY_TOP, 60, "independent, so any combination is takeable."),
				),
			),
		).toBeNull();
	});

	it("does not sum a relation that names a combinable pair beside a rival one", () => {
		expect(
			run(
				transcriptWith(
					round(
						LIKELY_TOP,
						60,
						"rivals on the date; either combines with the reminder email.",
					),
				),
			),
		).toBeNull();
	});

	it("does not sum a relation that never declares rivals", () => {
		expect(
			run(
				transcriptWith(
					round(
						LIKELY_TOP,
						10,
						"(A) and (B) conflict on the expiry date itself.",
					),
				),
			),
		).toBeNull();
	});

	it("does not sum where an option is declared unknowable", () => {
		const text = round(LIKELY_TOP, 10, "rivals — one expiry rule.").replace(
			"Confidence: 10% (2% - 18%). Simplest to explain, but leaves an open liability.",
			"Unknowable: no member data on expiry yet.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});
});
