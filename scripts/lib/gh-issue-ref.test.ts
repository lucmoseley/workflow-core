// @vitest-environment node

import { describe, expect, it } from "vitest";
import { issueWord } from "./gh-issue-ref.js";

describe("issueWord", () => {
	it("reads a bare or #-prefixed number with no repo", () => {
		expect(issueWord("12", [])).toEqual({ number: "12", repo: "" });
		expect(issueWord("#12", [])).toEqual({ number: "12", repo: "" });
	});

	it("reads an /issues/ or /pull/ URL's number and repo, as gh's issueURLRE does (#7800)", () => {
		for (const kind of ["issues", "pull"])
			expect(
				issueWord(`https://github.com/acme/tracker/${kind}/12`, []),
			).toEqual({ number: "12", repo: "acme/tracker" });
	});

	it("reads no issue from a non-number or a URL of another kind", () => {
		for (const word of [
			"abc",
			"https://github.com/acme/tracker/discussions/12",
		])
			expect(issueWord(word, [])).toBeNull();
	});
});
