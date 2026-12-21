import { median } from "./file-ci-time.js";
import { qualifyProse } from "./qualify-citations.js";
import { scriptCommand } from "./script-path.js";
import { buildStandaloneLine } from "./standalone-line.js";
import { TARGET_MS } from "./suite-ceiling.js";

export const TITLE = "Whole suite's lander median is over its time target";
// guess, R8385-2 on #8385
export const RUNS = 10;
export const TARGET_S = TARGET_MS / 1000;

export type Run = ReturnType<
	typeof import("./lander-run-record.js").readGreenWholeRuns
>[number];

export const secs = (s: number) => `${Math.round(s)} s`;
const day = (at: string) => at.slice(0, 10);
export const medianOf = (runs: Run[]) =>
	median(runs.map((r) => r.perShardSeconds));

export function firstCrossing(runs: Run[]): { at: string; since: boolean } {
	let at = "";
	for (let i = runs.length - 1; i >= RUNS - 1; i--) {
		if (medianOf(runs.slice(i - RUNS + 1, i + 1)) <= TARGET_S)
			return { at, since: false };
		at = runs[i]?.at ?? at;
	}
	return { at, since: true };
}

export function buildBody(
	last: Run[],
	crossing: { at: string; since: boolean },
	files: string[],
): string {
	const m = medianOf(last);
	return qualifyProse(
		[
			"Filed automatically by `report-whole-suite-median.mts`, from the daily repo checks. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
			"",
			`The median of this repo's last ${RUNS} green whole-suite lander runs is **${secs(m)}** per shard, against the ${secs(TARGET_S)} target every suite aims under (R7738-699, R7738-814). It ${crossing.since ? "was already over on" : "crossed it on"} ${day(crossing.at)}${crossing.since ? ", the earliest date the record can judge" : ""}.`,
			"",
			"A run's time is its suite step's seconds divided by its shards: an Actions run records the sum over its shard jobs, a local run is one shard.",
			"",
			"| Landed (UTC) | Commit | Tester | Suite time per shard |",
			"| --- | --- | --- | --- |",
			...last
				.toReversed()
				.map(
					(r) =>
						`| ${r.at.slice(0, 16).replace("T", " ")} | \`${r.sha.slice(0, 9)}\` | ${r.tester} | ${secs(r.perShardSeconds)} |`,
				),
			"",
			...files,
			"",
			"## What to do",
			"",
			`Cut the slowest test files by measured cost, profiled first, until the median is back under ${secs(TARGET_S)}. Re-read with \`${scriptCommand("report-whole-suite-median.mts")} --dry-run\`. The daily reading closes this issue once the median is at or under the target.`,
			"",
			buildStandaloneLine(
				"workflow-core's whole-suite time target, read in every adopter (workflow-core#8389).",
			),
		].join("\n"),
	);
}
