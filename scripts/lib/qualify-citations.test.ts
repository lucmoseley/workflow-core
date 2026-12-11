// @vitest-environment node
import { describe, expect, it } from "vitest";
import { qualifyProse } from "./qualify-citations.js";

describe("qualifyProse", () => {
	it.each([
		["a shorter run", "```"],
		["the other character", "~~~~"],
	])("keeps a fence open past %s (#7575)", (_, run) => {
		const fenced = ["````", run, "#12", "````"].join("\n");
		expect(qualifyProse(fenced)).toBe(fenced);
	});

	it("qualifies a citation after the fence closes", () => {
		expect(qualifyProse("```\nx\n```\n#12")).not.toMatch(/\n#12$/);
	});
});
