// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	BUCKET,
	NO_MARKER,
	spendShared,
	UNPRICED,
} from "./lib/priced-options-endings-testkit.ts";
import {
	pricedOptionsSandbox,
	runInJob,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("the bucket-deciding checks keep their own block budget (mantahostels#2544)", () => {
	it("still refuses an unmarked final turn after three round-shape blocks", () => {
		spendShared(UNPRICED);
		const reason = runInJob(transcriptWith(NO_MARKER))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
	});

	it("still refuses an unmarked final turn after three waiting: blocks", () => {
		spendShared("Dispatched it.\n\nwaiting: the notification.");
		const reason = runInJob(transcriptWith(NO_MARKER))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
	});

	it.each(BUCKET)(
		"still refuses %s after three round-shape blocks, in the wording of that limb",
		(_what, text, expected) => {
			spendShared(UNPRICED);
			expect(runInJob(transcriptWith(text))?.reason ?? "").toContain(expected);
		},
	);
});
