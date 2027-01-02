#!/usr/bin/env node
// #8389
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { CI_WORKFLOW } from "./lib/ci-workflow.js";
import { readCommitOrBroken } from "./lib/commit-sha.js";
import { judge, judgedNothing, SWEEPS_JUDGED } from "./lib/file-ci-time.js";
import { gitOrNull, gitOutcome, SHA_RE } from "./lib/git.js";
import { hostRoot } from "./lib/host-root.js";
import { originLabel } from "./lib/issue-origin.js";
import { readGreenWholeRuns, runRecordFile } from "./lib/lander-run-record.js";
import { VERIFIED_REF } from "./lib/landing-refs.js";
import { brokenError, outcomeOf } from "./lib/outcome-error.js";
import {
	buildBody,
	buildGateReading,
	buildLandedReading,
	firstCrossing,
	type Landing,
	medianOf,
	parseLanded,
	RUNS,
	secs,
	TARGET_S,
	TITLE,
} from "./lib/suite-median-ticket.mts";
import { readSweeps } from "./lib/sweep-reports.js";
import { takesLabel } from "./lib/takes-label.js";
import { readTicketComments } from "./lib/ticket-comments.mts";
import { closeCleared, fileOrRefresh } from "./lib/tracking-issue.js";

const ORIGIN = originLabel("repo-checks-script");
const TICKET = { title: TITLE, label: ORIGIN };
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

function countRunsHolding(
	root: string,
	sha: string,
	runs: readonly { sha: string }[],
): number {
	const tips = [...new Set(runs.map((r) => r.sha))].filter((s) =>
		SHA_RE.test(s),
	);
	const read = gitOutcome(
		["rev-list", "--ignore-missing", "--ancestry-path", `^${sha}`, ...tips],
		[],
		root,
	);
	if (!read.ok)
		throw brokenError(`git rev-list failed in ${root}: ${read.why}`);
	const holding = new Set([sha, ...read.out.split("\n")]);
	return runs.filter((run) => holding.has(run.sha)).length;
}

function isOnMain(root: string, sha: string): boolean {
	const base = gitOutcome(
		["merge-base", sha, `refs/remotes/${VERIFIED_REF}`],
		[],
		root,
	);
	if (!base.ok)
		throw brokenError(`git merge-base failed in ${root}: ${base.why}`);
	return base.out.trim() === sha;
}

function readLanding(
	root: string,
	named: string,
	runs: readonly { sha: string }[],
): Landing | null {
	const sha = SHA_RE.test(named) && readCommitOrBroken(named, root);
	return sha && isOnMain(root, sha)
		? { sha, runsHolding: countRunsHolding(root, sha, runs) }
		: null;
}

function readStatedLanding(
	ctx: Ctx,
	root: string,
	runs: readonly { sha: string }[],
): Landing | null {
	const named = parseLanded(readTicketComments(TICKET));
	if (named === null) return null;
	const landing = readLanding(root, named, runs);
	if (landing === null)
		ctx.say(
			`The newest speed-up comment names ${named}, a commit \`main\` does not hold, so no gate waits for it.`,
		);
	return landing;
}

export const SPEC: CheckSpec = {
	name: "whole-suite-median",
	usage:
		"node report-whole-suite-median.mts [--record <file>] [--reports <dir>] [--dry-run | --gate-check | --landed-check <commit>] [--json]",
	valueFlags: ["--record", "--reports", "--landed-check"],
	flags: ["--dry-run", "--gate-check"],
	run(ctx: Ctx) {
		const root = hostRoot();
		const file = ctx.value("--record", "") || runRecordFile(root);
		const runs = readGreenWholeRuns(file);
		const landed = ctx.value("--landed-check");
		if (landed !== null) {
			const landing = readLanding(root, landed, runs);
			ctx.say(
				landing === null
					? `unmet: \`main\` does not hold ${landed}`
					: buildLandedReading(landing),
			);
			return { okLine: "gate read, nothing filed." };
		}
		if (runs.length < RUNS)
			ctx.skip(
				`${runs.length} green whole-suite lander run(s) in ${file}, under the ${RUNS} a median needs.`,
			);
		const last = runs.slice(-RUNS);
		const m = medianOf(last);
		if (ctx.has("--gate-check")) {
			ctx.say(buildGateReading(last));
			return { okLine: "gate read, nothing filed." };
		}
		const reading = `the median of the last ${RUNS} green whole-suite lander runs is ${secs(m)} per shard`;
		if (m <= TARGET_S)
			return {
				okLine: closeCleared(
					TICKET,
					`${reading}, at or under the ${secs(TARGET_S)} target`,
					ctx.has("--dry-run"),
				),
			};
		const body = buildBody(
			last,
			firstCrossing(runs),
			slowestFiles(ctx, root),
			readStatedLanding(ctx, root, runs),
		);
		const found = `${reading}, over the ${secs(TARGET_S)} target`;
		if (ctx.has("--dry-run")) {
			ctx.say(body);
			return {
				okLine: `${found}: a filing run would file or refresh "${TITLE}".`,
			};
		}
		const filed = fileOrRefresh({
			...TICKET,
			labels: [ORIGIN],
			takes: takesLabel("implement"),
			body,
		});
		return { okLine: `${found}. ${filed.text}` };
	},
};

if (import.meta.main) runCheck(SPEC);
