// @vitest-environment node

import { expect, it } from "vitest";
import { latestLoneSuite } from "./whole-suite-runs.js";

const scope = {
	full: "flag" as const,
	modulesRun: 9,
	modulesTotal: 9,
	tests: 9,
	skipped: 0,
};
const buildGreen = (at: string, durationMs: number, over = {}) => ({
	sha: at,
	at,
	scope,
	durationMs,
	...over,
});

it("takes the latest green lone whole suite", () => {
	const lone = latestLoneSuite(
		[buildGreen("2026-11-01", 700_000), buildGreen("2026-11-02", 400_000)],
		[],
	);
	expect(lone?.durationMs).toBe(400_000);
});

it("passes over a shard and a run sized by its own worker count, either spelling", () => {
	const lone = latestLoneSuite(
		[
			buildGreen("2026-11-01", 700_000),
			buildGreen("2026-11-02", 300_000, {
				scope: { ...scope, shard: { index: 1, count: 2 } },
			}),
			buildGreen("2026-11-03", 900_000, {
				argv: ["--full=other", "--maxWorkers=3"],
			}),
			buildGreen("2026-11-04", 900_000, {
				argv: ["--full=other", "--max-workers=8"],
			}),
		],
		[],
	);
	expect(lone?.at).toBe("2026-11-01");
});

it("takes a ceiling kill of a lone whole suite after the green", () => {
	const kill = {
		sha: "k",
		at: "2026-11-02",
		ceilingKill: true,
		scope: { full: "flag" as const },
		durationMs: 840_000,
		argv: ["--full=other"],
	};
	expect(
		latestLoneSuite([buildGreen("2026-11-01", 400_000)], [kill])?.ceilingKill,
	).toBe(true);
});

it("is null where no lone whole suite is recorded", () => {
	expect(latestLoneSuite([], [])).toBe(null);
});
