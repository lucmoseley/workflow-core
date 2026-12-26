import { median } from "./file-ci-time.js";
import { lastEntry } from "./list-entry.mts";
import { qualifyProse } from "./qualify-citations.js";
import { scriptCommand } from "./script-path.js";
import { buildStandaloneLine } from "./standalone-line.js";
import { TARGET_MS } from "./suite-ceiling.js";

export const TITLE = "Whole suite's lander median is over its time target";
// guess, R8385-2 on workflow-core#8385
export const RUNS = 10;
export const TARGET_S = TARGET_MS / 1000;

export type Run = ReturnType<
	typeof import("./lander-run-record.js").readGreenWholeRuns
>[number];

export const secs = (s: number) => `${Math.round(s)} s`;
const day = (at: string) => at.slice(0, 10);
export const medianOf = (runs: Run[]) =>
	median(runs.map((r) => r.perShardSeconds));

const isLoadMissing = ({ tester, load }: Run) => tester === "local" && !load;
const ownSeconds = ({ perShardSeconds, load }: Run) =>
	load
		? perShardSeconds * Math.min(1, load.cores / load.mean) // ruling:R8595-1
		: perShardSeconds;
const ownMedianOf = (runs: Run[]) => median(runs.map(ownSeconds));
const leastOwnMedianOf = (runs: Run[]) =>
	median(runs.map((r) => (isLoadMissing(r) ? 0 : ownSeconds(r))));

type Cause = "machine" | "suite" | "undecided";
function causeOf(runs: Run[]): Cause {
	if (ownMedianOf(runs) <= TARGET_S) return "machine";
	return leastOwnMedianOf(runs) > TARGET_S ? "suite" : "undecided";
}

export function buildGateReading(runs: Run[]): string {
	const cause = causeOf(runs);
	if (cause === "undecided")
		return "unmet: too few runs carry a load to tell a slow suite from a busy machine";
	return `${cause === "suite" ? "met" : "unmet"}: with each run's load taken out, the median is ${secs(ownMedianOf(runs))} against ${secs(TARGET_S)}`;
}

const loadCell = ({ tester, load }: Run) => {
	if (load) return `${load.mean.toFixed(1)} on ${load.cores} cores`;
	return tester === "actions" ? "its own runner" : "not recorded";
};

function buildLoadReading(last: Run[]): string[] {
	const missing = last.filter(isLoadMissing).length;
	const missingLine = `${missing} of the ${last.length} runs carry no load, and count at their measured time.`;
	if (last.every((r) => !r.load)) return missing > 0 ? [missingLine, ""] : [];
	return [
		`With each run's load taken out, the median is **${secs(ownMedianOf(last))}**. Load is the machine's 1-minute load average, averaged over the run, the run's own workers included. Above one per core the run gets only its share of the machine, so its time is scaled by cores divided by load.${missing > 0 ? ` ${missingLine}` : ""}`,
		"",
	];
}

const COMMAND = scriptCommand("report-whole-suite-median.mts");

const CUT_TESTS = `Cut the slowest test files by measured cost, profiled first. Re-read with \`${COMMAND} --dry-run\`. The daily reading closes this issue once the median is at or under the target.`;

function buildMachineLimit(last: Run[]): string {
	const { cores } = lastEntry(
		last.flatMap((r) => r.load ?? []),
		"run with a load",
	);
	const limit = (cores * TARGET_S) / ownMedianOf(last);
	return `At this reading the machine's load, not the suite, puts the median over: the suite meets ${secs(TARGET_S)} up to a load of about ${limit.toFixed(1)} on ${cores} cores.`;
}

function buildAdvice(last: Run[]): string[] {
	const cause = causeOf(last);
	if (cause === "suite") return [CUT_TESTS];
	const why =
		cause === "machine"
			? buildMachineLimit(last)
			: "At this reading too few runs carry a load to tell a slow suite from a busy machine.";
	return [
		`${why} Cut no tests while a gate line stands below. Once it is gone, the suite's own time is over the target, and the work is this:`,
		"",
		CUT_TESTS,
		"",
		`**Gated on:** the median with each run's load taken out reads over the target — check: ${COMMAND} --gate-check 2>&1 — abandon if: the measured median is back at or under the target`,
		"**Gate basis:** an event, not a window: the daily reading rewrites this issue from the lander's run record.",
	];
}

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
			`The median of this repo's last ${RUNS} green whole-suite lander runs is **${secs(m)}** per shard, against the ${secs(TARGET_S)} target (R7738-699, R7738-814). It ${crossing.since ? "was already over on" : "crossed it on"} ${day(crossing.at)}${crossing.since ? ", the earliest date the record can judge" : ""}.`,
			"",
			"A run's time is its suite step's seconds divided by its shards: an Actions run records the sum over its shard jobs, a local run is one shard.",
			"",
			"| Landed (UTC) | Commit | Tester | Suite time per shard | Load |",
			"| --- | --- | --- | --- | --- |",
			...last
				.toReversed()
				.map(
					(r) =>
						`| ${r.at.slice(0, 16).replace("T", " ")} | \`${r.sha.slice(0, 9)}\` | ${r.tester} | ${secs(r.perShardSeconds)} | ${loadCell(r)} |`,
				),
			"",
			...buildLoadReading(last),
			...files,
			"",
			"## What to do",
			"",
			...buildAdvice(last),
			"",
			buildStandaloneLine(
				"workflow-core's whole-suite time target, read in every adopter (workflow-core#8389).",
			),
		].join("\n"),
	);
}
