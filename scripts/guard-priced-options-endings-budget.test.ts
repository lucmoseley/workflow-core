import { describe, expect, it } from "vitest";
import {
	bucket,
	noMarker,
	runInJob,
	spendShared,
	transcriptWith,
	unpriced,
} from "./lib/priced-options-endings-testkit.ts";

describe("the bucket-deciding checks keep their own block budget (mantahostels#2544)", () => {
	it("still refuses an unmarked final turn after three round-shape blocks", () => {
		spendShared(unpriced);
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
	});

	it("still refuses an unmarked final turn after three waiting: blocks", () => {
		spendShared("Dispatched it.\n\nwaiting: the notification.");
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
	});

	it.each(bucket)(
		"still refuses %s after three round-shape blocks, in the wording of that limb",
		(_what, text, expected) => {
			spendShared(unpriced);
			expect(runInJob(transcriptWith(text))?.reason ?? "").toContain(expected);
		},
	);
});
