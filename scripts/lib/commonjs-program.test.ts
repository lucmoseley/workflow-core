import { describe, expect, it } from "vitest";
import { isJudgedAddedProgram } from "./commonjs-program.mts";
import { coreOwnedPaths } from "./core-owned-files.js";

describe("isJudgedAddedProgram", () => {
	it("judges an added .js library under scripts/", () => {
		expect(isJudgedAddedProgram("scripts/lib/new-lib.js")).toBe(true);
	});

	it("spares every path the core owns in an adopter, so a skeleton commit adding one is not refused", () => {
		expect(coreOwnedPaths().filter(isJudgedAddedProgram)).toEqual([]);
	});
});
