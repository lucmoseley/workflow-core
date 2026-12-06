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

	it("ends a sentence at a line break, a question mark or a bang", () => {
		expect(clipToSentence("One two.\nThree four five", 12)).toBe("One two.");
		expect(clipToSentence("One two? Three four five", 12)).toBe("One two?");
		expect(clipToSentence("One two! Three four five", 12)).toBe("One two!");
	});

	it("never ends inside a backtick span", () => {
		expect(clipToSentence("Run `a. b c d` then more text here", 16)).toBe(
			"Run `a. b c d` …",
		);
	});

	it("cuts with an ellipsis exactly at the limit where no sentence ends inside it", () => {
		const cut = clipToSentence("abcdefghij", 5);
		expect(cut).toBe("abcd…");
		expect(cut).toHaveLength(5);
	});

	it("cuts with an ellipsis where the last sentence end keeps under half", () => {
		expect(clipToSentence(". abcdefghijklmnop", 12)).toBe(". abcdefghi…");
		expect(clipToSentence("Err. abcdefghijklmnop", 12)).toBe("Err. abcdef…");
	});

	it("never splits a surrogate pair at the cut", () => {
		expect(clipToSentence("abc😀defgh", 5)).toBe("abc…");
	});

	it("returns nothing for a limit under one", () => {
		expect(clipToSentence("abc", 0)).toBe("");
	});
});
