// @vitest-environment node

import { beforeEach, describe, expect, it } from "vitest";
import {
	noteRender,
	takePrep,
	takeRenders,
	timedSnapshot,
	validPrep,
	validRenders,
} from "./run-prep.mts";

beforeEach(() => {
	takePrep();
});

describe("what a test call spent before vitest started (#7925)", () => {
	it("gives nothing where nothing was measured", () => {
		expect(takePrep()).toBeNull();
	});

	it("sums every render of one call, judging the cache by the first", () => {
		noteRender({ ms: 3000, derived: 900, tests: 900 });
		noteRender({ ms: 1600, derived: 0, tests: 900 });
		expect(takePrep()).toEqual({
			renderS: 4.6,
			renders: 2,
			deriveCache: "miss",
			rowsDerived: 900,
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

	it("splits out the render and snapshot time spent in the queue wait", () => {
		noteRender({ ms: 1200, derived: 0, tests: 10 });
		noteRender({ ms: 500, derived: 1, tests: 10 }, { inWait: true });
		timedSnapshot(() => null, { inWait: true });
		timedSnapshot(() => null);
		expect(takePrep()).toEqual({
			renderS: 1.7,
			renderInWaitS: 0.5,
			renders: 2,
			deriveCache: "hit",
			rowsDerived: 1,
			snapshotS: expect.any(Number),
			snapshotInWaitS: expect.any(Number),
		});
	});

	it("times the snapshot and its worktree, kept when making one throws", () => {
		expect(timedSnapshot(() => "made")).toBe("made");
		expect(() =>
			timedSnapshot(() => {
				throw new Error("no worktree");
			}),
		).toThrow("no worktree");
		expect(takePrep()).toEqual({ snapshotS: expect.any(Number) });
	});

	it("hands a child process its own renders alone, leaving the snapshot", () => {
		timedSnapshot(() => null);
		expect(takeRenders()).toEqual([]);
		noteRender({ ms: 700, derived: 2, tests: 5 }, { inWait: true });
		expect(takeRenders()).toEqual([{ ms: 700, derived: 2, tests: 5 }]);
		expect(takeRenders()).toEqual([]);
		expect(takePrep()).toEqual({ snapshotS: expect.any(Number) });
	});

	it("reads a forged field as absent and keeps the rest", () => {
		expect(
			validPrep({
				renderS: -1,
				renders: 1.5,
				deriveCache: "warm",
				rowsDerived: 2,
			}),
		).toEqual({ rowsDerived: 2 });
		expect(validPrep({ renderS: "2" })).toBeNull();
		expect(
			validRenders([{ ms: 1, derived: 0, tests: 1 }, { ms: "1" }, null]),
		).toEqual([{ ms: 1, derived: 0, tests: 1 }]);
		expect(validRenders("fast")).toEqual([]);
	});
});
