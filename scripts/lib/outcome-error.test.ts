// @vitest-environment node

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const requireHere = createRequire(import.meta.url);
type OutcomeError = typeof import("./outcome-error.js");

const freshCopy = (): OutcomeError => {
	delete requireHere.cache[requireHere.resolve("./outcome-error.js")];
	return requireHere("./outcome-error.js") as OutcomeError;
};

describe("outcome-error across two loaded copies of the module", () => {
	it("recognises a malformed answer one copy made in the other, as an ESM import left behind by a require.cache purge does", () => {
		const first = freshCopy();
		const second = freshCopy();

		expect(first).not.toBe(second);
		expect(second.isMalformedAnswer(first.malformedAnswerError("x"))).toBe(
			true,
		);
	});

	it("reads one copy's BROKEN in the other", () => {
		const first = freshCopy();
		const second = freshCopy();

		expect(second.isOutcomeError(first.brokenError("x"))).toBe(true);
	});

	it("still refuses a plain Error", () => {
		const { isMalformedAnswer, isOutcomeError } = freshCopy();

		expect(isMalformedAnswer(new Error("x"))).toBe(false);
		expect(isOutcomeError(new Error("x"))).toBe(false);
	});
});
