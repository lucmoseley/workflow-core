#!/usr/bin/env node
// #8389
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { CI_WORKFLOW } from "./lib/ci-workflow.js";
import { judge, median } from "./lib/file-ci-time.js";
import { gh } from "./lib/gh.js";
import { gitOrNull } from "./lib/git.js";
import { hostRoot } from "./lib/host-root.js";
import { originLabel } from "./lib/issue-origin.js";
import { readGreenWholeRuns, runRecordFile } from "./lib/lander-run-record.js";
import { outcomeOf } from "./lib/outcome-error.js";
import { qualifyProse } from "./lib/qualify-citations.js";
import { scriptCommand } from "./lib/script-path.js";
import { buildStandaloneLine } from "./lib/standalone-line.js";
import { TARGET_MS } from "./lib/suite-ceiling.js";
import { readSweeps } from "./lib/sweep-reports.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh, openTrackingIssue } from "./lib/tracking-issue.js";

export const TITLE = "Whole suite's lander median is over its time target";
const ORIGIN = originLabel("repo-checks-script");
// guess, R8385-2 on #8385
export const RUNS = 10;
// guess
const SLOWEST = 10;
const TARGET_S = TARGET_MS / 1000;

type Run = ReturnType<typeof readGreenWholeRuns>[number];

const secs = (s: number) => `${Math.round(s)} s`;
const day = (at: string) => at.slice(0, 10);
const medianOf = (runs: Run[]) => median(runs.map((r) => r.suiteSeconds));

/** The run whose landing took the median of its last RUNS over the target, in the streak still running. */
export function firstCrossing(runs: Run[]): { at: string; since: boolean } {
	let at = "";
	for (let i = runs.length - 1; i >= RUNS - 1; i--) {
		if (medianOf(runs.slice(i - RUNS + 1, i + 1)) <= TARGET_S)
			return { at, since: false };
		at = runs[i]?.at ?? at;
	}
	return { at, since: true };
}

function slowestFiles(ctx: Ctx, root: string): string[] {
	if (
		!ctx.has("--reports") &&
		!gitOrNull(["ls-files", "--", CI_WORKFLOW], { cwd: root })?.trim()
	)
		return [
			`No per-file cost record is readable here: this repo runs no \`${CI_WORKFLOW}\` sweep, so no slowest files are listed.`,
		];
	let verdict: ReturnType<typeof judge>;
	try {
		verdict = judge(readSweeps(ctx), 0);
	} catch (e) {
		if (e instanceof Error && outcomeOf(e) === "SKIP")
			return [`No per-file list: ${e.message}`];
		throw e;
	}
	if (!verdict.judged)
		return [
			`No per-file list: ${verdict.runs.length} \`${CI_WORKFLOW}\` sweep(s) with vitest reports readable, too few for a median.`,
		];
	return [
		`The ${SLOWEST} slowest test files by median CI time over the sweeps ${verdict.runs.slice(0, 3).join(", ")}:`,
		"",
		...verdict.over
			.slice(0, SLOWEST)
			.map((f) => `- ${secs(f.medianSeconds)} — \`${f.file}\``),
	];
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
			`The median of this repo's last ${RUNS} green whole-suite lander runs is **${secs(m)}**, against the ${secs(TARGET_S)} target every suite aims under (R7738-699, R7738-814). It ${crossing.since ? "was already over on" : "crossed it on"} ${day(crossing.at)}${crossing.since ? ", the earliest date the record can judge" : ""}.`,
			"",
			"| Landed (UTC) | Commit | Tester | Suite time |",
			"| --- | --- | --- | --- |",
			...last
				.toReversed()
				.map(
					(r) =>
						`| ${r.at.slice(0, 16).replace("T", " ")} | \`${r.sha.slice(0, 9)}\` | ${r.tester} | ${secs(r.suiteSeconds)} |`,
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

function closeCleared(ctx: Ctx, none: string): string {
	const open = openTrackingIssue({ title: TITLE, label: ORIGIN });
	if (open === null) return `${none}: nothing filed.`;
	if (ctx.has("--dry-run"))
		return `${none}: a filing run would close #${open.number}.`;
	gh([
		"issue",
		"close",
		String(open.number),
		"--comment",
		`**Cleared:** ${none}.`,
	]);
	return `${none}: closed #${open.number}.`;
}

export const SPEC: CheckSpec = {
	name: "whole-suite-median",
	usage:
		"node report-whole-suite-median.mts [--record <file>] [--reports <dir>] [--dry-run] [--json]",
	valueFlags: ["--record", "--reports"],
	flags: ["--dry-run"],
	run(ctx: Ctx) {
		const root = hostRoot();
		const file = ctx.value("--record", "") || runRecordFile(root);
		const runs = readGreenWholeRuns(file);
		if (runs.length < RUNS)
			ctx.skip(
				`${runs.length} green whole-suite lander run(s) in ${file}, under the ${RUNS} a median needs.`,
			);
		const last = runs.slice(-RUNS);
		const m = medianOf(last);
		const reading = `the median of the last ${RUNS} green whole-suite lander runs is ${secs(m)}`;
		if (m <= TARGET_S)
			return {
				okLine: closeCleared(
					ctx,
					`${reading}, at or under the ${secs(TARGET_S)} target`,
				),
			};
		const body = buildBody(last, firstCrossing(runs), slowestFiles(ctx, root));
		const found = `${reading}, over the ${secs(TARGET_S)} target`;
		if (ctx.has("--dry-run")) {
			ctx.say(body);
			return {
				okLine: `${found}: a filing run would file or refresh "${TITLE}".`,
			};
		}
		const filed = fileOrRefresh({
			title: TITLE,
			label: ORIGIN,
			labels: [ORIGIN],
			takes: takesLabel("implement"),
			body,
		});
		return { okLine: `${found}. ${filed.text}` };
	},
};

if (import.meta.main) runCheck(SPEC);
