// @vitest-environment node

import { describe, expect, it } from "vitest";
import { requiredLiterals } from "./fault-signature.js";

const buildRegex = (pattern: string) =>
	({ kind: "regex", pattern, scope: "both" }) as const;

describe("requiredLiterals", () => {
	it.each([
		[
			"Windows itself has \\d+ MB free \\(memwatch's win_avail_mb\\), under the",
			["Windows itself has ", " MB free (memwatch's win_avail_mb), under the"],
		],
		[
			"MB free \\(memwatch's win_avail_mb\\), under (?:the|its) floor",
			["MB free (memwatch's win_avail_mb), under "],
		],
		["lander dropped refs?/x", ["lander dropped ref"]],
		["lander dropped [a-z]+ refs", ["lander dropped "]],
		["held back{2,3} lines", ["held bac"]],
		["short", []],
		["one long run|another long run", []],
		["needs \\x41 escape here", []],
	])("%j needs %j", (pattern, runs) => {
		expect(requiredLiterals(buildRegex(pattern))).toEqual(runs);
	});

	it("reads no text from a guard needle", () => {
		expect(requiredLiterals({ kind: "needle", key: "k" })).toEqual([]);
	});
});
