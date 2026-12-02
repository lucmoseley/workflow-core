// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	brokenError,
	isMalformedAnswer,
	isOutcomeError,
	malformedAnswerError,
} from "./outcome-error.js";

describe("outcome-error", () => {
	it("recognises its own errors", () => {
		expect(isOutcomeError(brokenError("x"))).toBe(true);
		expect(isMalformedAnswer(malformedAnswerError("x"))).toBe(true);
	});

	it("refuses a plain Error", () => {
		expect(isOutcomeError(new Error("x"))).toBe(false);
		expect(isMalformedAnswer(new Error("x"))).toBe(false);
	});
});
