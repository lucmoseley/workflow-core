// @vitest-environment node

import { describe, expect, it } from "vitest";
import { BUCKET, NO_MARKER } from "./lib/priced-options-endings-testkit.ts";
import {
	pricedOptionsSandbox,
	runInJob,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("the bucket-deciding checks keep their own block budget (mantahostels#2544)", () => {
	it.each(BUCKET)(
		"spending %s's own counter leaves the unmarked check armed",
		(_what, text, expected) => {
			const own = transcriptWith(text);
			for (let i = 0; i < 3; i++)
				expect(runInJob(own)?.reason ?? "").toContain(expected);
			const reason = runInJob(transcriptWith(NO_MARKER))?.reason ?? "";
			expect(reason).toContain("carrying neither status marker");
		},
	);

	it("still caps the unmarked check itself at three, so no loop is unbounded", () => {
		const transcript = transcriptWith(NO_MARKER);
		for (let i = 0; i < 3; i++) expect(runInJob(transcript)).not.toBeNull();
		expect(runInJob(transcript)).toBeNull();
	});
});
