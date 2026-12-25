// #8470
// @vitest-environment node

import { describe, expect, it } from "vitest";
import { payloadsOf, replaySettled } from "./census-replay.mts";
import {
	buildCounted,
	buildReading,
	ceiling,
	REL,
	settleAt,
	takeRuns,
} from "./census-replay-kept-testkit.ts";
import { buildEchoing, dir, shaOf } from "./census-replay-testkit.ts";
import { CeilingPassed } from "./git-ceiling.js";

describe("a payload killed before it finishes (#8470)", () => {
	it("leaves a move both sides printed standing where its confirming run is killed", () => {
		const cutLater = buildCounted(
			"cut-later",
			'[ $(wc -l < "$RAN") -gt 2 ] && kill -9 $$; cat scripts/a.txt',
		);
		const moved = { [REL]: ["cut-later"] };
		expect(settleAt("HEAD", "HEAD^", cutLater)).toEqual(moved);
		expect(takeRuns()).toHaveLength(4);
	});

	const buildKilled = (times: number) =>
		buildCounted(
			"killed",
			`[ $(wc -l < "$RAN") -le ${times} ] && kill -9 $$; printf done`,
		);

	it("gives its verdict from one more run", () => {
		expect(settleAt("HEAD", "HEAD^", buildKilled(1))).toEqual({});
		expect(takeRuns()).toEqual(["two", "two", "one"]);
		expect(settleAt("HEAD", "HEAD^", buildKilled(1))).toEqual({});
		expect(takeRuns()).toEqual([]);
	});

	it("refuses as unfinished, and is not kept, where that run is killed too", () => {
		expect(() => settleAt("HEAD", "HEAD^", buildKilled(2))).toThrow(
			expect.objectContaining({ unfinished: true }),
		);
		expect(takeRuns()).toEqual(["two", "two"]);
		expect(() => settleAt("HEAD", "HEAD^", buildKilled(2))).toThrow(
			"did not finish at HEAD: killed by SIGKILL",
		);
	});

	const settleBeside = (at = ceiling) =>
		replaySettled(
			dir,
			{ sha: shaOf("HEAD"), rev: "HEAD" },
			{
				[REL]: {
					anchor: shaOf("HEAD^"),
					payloads: payloadsOf(REL, [
						buildReading(),
						buildEchoing("killed", 'process.kill(process.pid, "SIGKILL")'),
					]),
				},
			},
			{ ceiling: at },
		);

	it("leaves what finished beside it kept", () => {
		expect(settleBeside).toThrow("killed by SIGKILL");
		expect(takeRuns()).toEqual(["two"]);
		expect(settleBeside).toThrow("killed by SIGKILL");
		expect(takeRuns()).toEqual([]);
	});

	it("leaves what finished beside it kept where the ceiling passes before its second run", () => {
		let checkouts = 0;
		const { passed } = settleBeside({
			...ceiling,
			git: (args, opts, what) => {
				if (what.startsWith("git checkout")) checkouts += 1;
				if (checkouts > 1) throw new CeilingPassed("out of time");
				return ceiling.git(args, opts, what);
			},
		});
		expect(passed).toBeInstanceOf(CeilingPassed);
		expect(takeRuns()).toEqual(["two"]);
		settleAt("HEAD", "HEAD^");
		expect(takeRuns()).toEqual(["one"]);
	});
});
