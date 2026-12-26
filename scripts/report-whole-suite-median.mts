#!/usr/bin/env node
// #8389
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { CI_WORKFLOW } from "./lib/ci-workflow.js";
import { judge, judgedNothing, SWEEPS_JUDGED } from "./lib/file-ci-time.js";
import { gitOrNull } from "./lib/git.js";
import { hostRoot } from "./lib/host-root.js";
import { originLabel } from "./lib/issue-origin.js";
import { readGreenWholeRuns, runRecordFile } from "./lib/lander-run-record.js";
import { outcomeOf } from "./lib/outcome-error.js";
import {
	buildBody,
	firstCrossing,
	machineExplains,
	medianOf,
	ownMedianOf,
	RUNS,
	secs,
	TARGET_S,
	TITLE,
} from "./lib/suite-median-ticket.mts";
import { readSweeps } from "./lib/sweep-reports.js";
import { takesLabel } from "./lib/takes-label.js";
import { closeCleared, fileOrRefresh } from "./lib/tracking-issue.js";

const ORIGIN = originLabel("repo-checks-script");
// guess, #8389
const SLOWEST = 10;
const EVERY_FILE = 0;

function slowestFiles(ctx: Ctx, root: string): string[] {
	if (
		!ctx.has("--reports") &&
		!gitOrNull(["ls-files", "--", CI_WORKFLOW], { cwd: root })?.trim()
	)
		return [
			`No per-file cost record is readable here: this repo runs no \`${CI_WORKFLOW}\` sweep.`,
		];
	let verdict: ReturnType<typeof judge>;
	try {
		verdict = judge(readSweeps(ctx), EVERY_FILE);
	} catch (e) {
		if (e instanceof Error && outcomeOf(e) === "SKIP")
			return [`No per-file list: ${e.message}`];
		throw e;
	}
	if (!verdict.judged)
		return [`No per-file list: ${judgedNothing(verdict.runs)}`];
	return [
		`The ${SLOWEST} slowest test files by median CI time over the sweeps ${verdict.runs.slice(0, SWEEPS_JUDGED).join(", ")}:`,
		"",
		...verdict.over
			.slice(0, SLOWEST)
			.map((f) => `- ${secs(f.medianSeconds)} — \`${f.file}\``),
	];
}

export const SPEC: CheckSpec = {
	name: "whole-suite-median",
	usage:
		"node report-whole-suite-median.mts [--record <file>] [--reports <dir>] [--dry-run | --gate-check] [--json]",
	valueFlags: ["--record", "--reports"],
	flags: ["--dry-run", "--gate-check"],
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
		if (ctx.has("--gate-check")) {
			ctx.say(
				`${machineExplains(last) ? "unmet" : "met"}: with each run's load taken out, the median is ${secs(ownMedianOf(last))} against ${secs(TARGET_S)}`,
			);
			return { okLine: "gate read, nothing filed." };
		}
		const reading = `the median of the last ${RUNS} green whole-suite lander runs is ${secs(m)} per shard`;
		if (m <= TARGET_S)
			return {
				okLine: closeCleared(
					{ title: TITLE, label: ORIGIN },
					`${reading}, at or under the ${secs(TARGET_S)} target`,
					ctx.has("--dry-run"),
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
