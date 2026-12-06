import { describe, expect, it } from "vitest";
import { clipToSentence } from "./clip-sentence.mts";

describe("clipToSentence", () => {
	it("keeps text that fits", () => {
		expect(clipToSentence("One. Two.", 20)).toBe("One. Two.");
	});

	it("ends at the last whole sentence that fits", () => {
		expect(clipToSentence("One two. Three four. Five six.", 25)).toBe(
			"One two. Three four.",
		);
	});

	it("keeps a sentence ending exactly at the limit", () => {
		expect(clipToSentence("One two. Three.", 8)).toBe("One two.");
	});

	it("cuts with an ellipsis where no sentence ends inside the limit", () => {
		expect(clipToSentence("abcdefghij", 5)).toBe("abcd…");
	});
});
