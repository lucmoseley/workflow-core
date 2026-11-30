// @vitest-environment node
import { describe, expect, it } from "vitest";

const { compareVersions, parseTag } = require("./compare-versions.js") as {
	compareVersions: (a: number[], b: number[]) => number;
	parseTag: (tag: string) => [number, number, number] | null;
};

describe("ordering two versions by numeric part", () => {
	it.each([
		[[1, 2, 3], [1, 2, 3], 0],
		[[1, 10, 0], [1, 9, 9], 1],
		[[1, 9, 9], [1, 10, 0], -1],
		[[2, 0, 0], [1, 99, 99], 1],
		[[2, 6, 1, 0], [2, 6, 1], 0],
		[[2, 6, 1], [2, 6, 1, 1], -1],
		[[2, 6, 1, 2], [2, 6, 1], 1],
	])("%j against %j has sign %d", (a, b, sign) => {
		expect(Math.sign(compareVersions(a, b))).toBe(sign);
	});
});

describe("parsing a release tag", () => {
	it.each([
		["v3.0.0", [3, 0, 0]],
		["3.10.2", [3, 10, 2]],
		["v3.0.0-rc.1", [3, 0, 0]],
		["v3.0.0+build.7", [3, 0, 0]],
	])("%s parses to %j", (tag, parts) => {
		expect(parseTag(tag)).toEqual(parts);
	});

	it.each([
		"main",
		"v3",
		"v3.1",
		"v3.1.x",
		"3.1.0.4",
		"refs/tags/v3.0.0",
		"v3.0.0-",
		"v3.0.0+a/b",
		"",
	])("%j names no x.y.z", (tag) => {
		expect(parseTag(tag)).toBeNull();
	});
});
