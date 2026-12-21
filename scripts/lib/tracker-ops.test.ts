// @vitest-environment node
import { describe, expect, it } from "vitest";
import { commentsOrNoneIfGone } from "./tracker-ops.js";

describe("reading the comments of an issue that may be gone (#8376)", () => {
	it("reads a gone issue's comments as none, and throws any other failure", () => {
		const fail = (stderr: string) => () => {
			throw Object.assign(new Error("gh failed"), { stderr });
		};
		expect(commentsOrNoneIfGone(fail("gh: Not Found (HTTP 404)"))).toEqual([]);
		expect(() =>
			commentsOrNoneIfGone(fail("gh: Bad credentials (HTTP 401)")),
		).toThrow("gh failed");
	});
});
