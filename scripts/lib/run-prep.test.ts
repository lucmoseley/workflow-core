// @vitest-environment node

import { beforeEach, describe, expect, it } from "vitest";
import {
	noteRender,
	takePrep,
	takeRenderCost,
	timedSnapshot,
} from "./run-prep.js";

beforeEach(() => {
	takePrep();
});

describe("what a test call spent before vitest started (#7925)", () => {
	it("gives nothing where nothing was measured", () => {
		expect(takePrep()).toBeNull();
	});

	it("sums every render of one call, judging the cache on the sum", () => {
		noteRender({ ms: 1200, derived: 0, tests: 10 });
		noteRender({ ms: 800, derived: 4, tests: 10 });
		expect(takePrep()).toEqual({
			renderS: 2,
			deriveCache: "partial",
			rowsDerived: 4,
		});
		expect(takePrep()).toBeNull();
	});

	it.each([
		[0, 10, "hit"],
		[10, 10, "miss"],
		[3, 10, "partial"],
		[0, 0, "hit"],
	])("reads %i of %i rows derived as a %s", (derived, tests, outcome) => {
		noteRender({ ms: 1, derived, tests });
		expect(takePrep()?.deriveCache).toBe(outcome);
	});

	it("marks a render that ran in the queue wait", () => {
		noteRender({ ms: 500, derived: 1, tests: 1 }, { inWait: true });
		expect(takePrep()).toMatchObject({ renderS: 0.5, renderInWait: true });
	});

	it("times the snapshot and its worktree, kept when making one throws", () => {
		expect(timedSnapshot(() => "made")).toBe("made");
		expect(() =>
			timedSnapshot(() => {
				throw new Error("no worktree");
			}),
		).toThrow("no worktree");
		const prep = takePrep();
		expect(Object.keys(prep ?? {})).toEqual(["snapshotS"]);
		expect(prep?.snapshotS).toBeGreaterThanOrEqual(0);
	});

	it("hands the render child its own renders' cost alone, leaving the snapshot", () => {
		timedSnapshot(() => null);
		expect(takeRenderCost()).toBeNull();
		noteRender({ ms: 700, derived: 2, tests: 5 });
		expect(takeRenderCost()).toEqual({ ms: 700, derived: 2, tests: 5 });
		expect(takeRenderCost()).toBeNull();
		expect(Object.keys(takePrep() ?? {})).toEqual(["snapshotS"]);
	});
});
