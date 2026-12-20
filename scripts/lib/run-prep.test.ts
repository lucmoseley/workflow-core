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
		noteRender({ ms: 3000, parsed: 900, files: 900 });
		noteRender({ ms: 1600, parsed: 0, files: 900 });
		expect(takePrep()).toEqual({
			renderS: 4.6,
			renders: 2,
			deriveCache: "miss",
			filesParsed: 900,
		});
		expect(takePrep()).toBeNull();
	});

	it.each([
		[0, 10, "hit"],
		[10, 10, "miss"],
		[3, 10, "partial"],
		[0, 0, "hit"],
	])("reads %i of %i files parsed as a %s", (parsed, files, outcome) => {
		noteRender({ ms: 1, parsed, files });
		expect(takePrep()?.deriveCache).toBe(outcome);
	});

	it("splits out the render and snapshot time spent in the queue wait", () => {
		noteRender({ ms: 1200, parsed: 0, files: 10 });
		noteRender({ ms: 500, parsed: 1, files: 10 }, { inWait: true });
		timedSnapshot(() => null, { inWait: true });
		timedSnapshot(() => null);
		expect(takePrep()).toEqual({
			renderS: 1.7,
			renderInWaitS: 0.5,
			renders: 2,
			deriveCache: "hit",
			filesParsed: 1,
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
		noteRender({ ms: 700, parsed: 2, files: 5 }, { inWait: true });
		expect(takeRenders()).toEqual([{ ms: 700, parsed: 2, files: 5 }]);
		expect(takeRenders()).toEqual([]);
		expect(takePrep()).toEqual({ snapshotS: expect.any(Number) });
	});

	it("reads a forged field as absent and keeps the rest", () => {
		expect(
			validPrep({
				renderS: -1,
				renders: 1.5,
				deriveCache: "warm",
				filesParsed: 2,
			}),
		).toEqual({ filesParsed: 2 });
		expect(validPrep({ renderS: "2" })).toBeNull();
		expect(
			validRenders([{ ms: 1, parsed: 0, files: 1 }, { ms: "1" }, null]),
		).toEqual([{ ms: 1, parsed: 0, files: 1 }]);
		expect(validRenders("fast")).toEqual([]);
	});
});
