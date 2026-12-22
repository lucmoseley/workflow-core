#!/usr/bin/env node
// #8096
import fs from "node:fs";
import path from "node:path";
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { judge, judgedNothing, SWEEPS_JUDGED } from "./lib/file-ci-time.js";
import { worktreeRoot } from "./lib/host-root.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { originLabel } from "./lib/issue-origin.js";
import {
	BUDGET,
	buildBody,
	readReasons,
	splitByReason,
	TITLE,
} from "./lib/slow-test-ticket.mts";
import { FILE_BUDGET_MS } from "./lib/suite-ceiling.js";
import { readSweeps } from "./lib/sweep-reports.js";
import { takesLabel } from "./lib/takes-label.js";
import {
	closeCleared,
	fileOrRefresh,
	findTrackingIssuesByPrefix,
} from "./lib/tracking-issue.js";

const ORIGIN = originLabel("repo-checks-script");

const TICKET = { title: TITLE, label: ORIGIN };

function readStatedReasons(): Map<string, string> {
	const comments = findTrackingIssuesByPrefix(
		{ titlePrefix: TITLE, label: ORIGIN },
		"all",
	)
		.filter((t) => t.title === TITLE)
		.flatMap((t) => readIssueComments("{owner}/{repo}", t.number))
		.sort((a, b) => a.created_at.localeCompare(b.created_at));
	return readReasons(comments.map((c) => c.body));
}

export const SPEC: CheckSpec = {
	name: "slow-test-files",
	usage:
		"node report-slow-test-files.mts [--reports <dir>] [--dry-run] [--json]",
	valueFlags: ["--reports"],
	flags: ["--dry-run"],
	run(ctx: Ctx) {
		const verdict = judge(readSweeps(ctx), FILE_BUDGET_MS);
		if (!verdict.judged) ctx.skip(judgedNothing(verdict.runs));
		const { over, runs } = verdict;
		if (over.length === 0)
			return {
				okLine: closeCleared(
					TICKET,
					`no test file's median CI time over its last ${SWEEPS_JUDGED} sweeps is over ${BUDGET}`,
					ctx.has("--dry-run"),
				),
			};
		const root = worktreeRoot();
		const { toCut, excused } = splitByReason(over, readStatedReasons(), (f) =>
			fs.existsSync(path.join(root, f)),
		);
		for (const f of excused)
			ctx.say(
				`  ${Math.round(f.medianSeconds)} s  ${f.file}, not to be cut: ${f.reason}`,
			);
		if (toCut.length === 0)
			return {
				okLine: closeCleared(
					TICKET,
					`each of the ${excused.length} test file(s) over ${BUDGET} has a stated reason`,
					ctx.has("--dry-run"),
				),
			};
		const found = `${toCut.length} test file(s) to cut to ${BUDGET}, ${excused.length} more with a stated reason`;
		if (ctx.has("--dry-run")) {
			for (const f of toCut)
				ctx.say(`  ${Math.round(f.medianSeconds)} s  ${f.file}`);
			return {
				okLine: `${found}: a filing run would file or refresh "${TITLE}".`,
			};
		}
		const filed = fileOrRefresh({
			...TICKET,
			labels: [ORIGIN],
			takes: takesLabel("implement"),
			body: buildBody({ toCut, excused, runs, sweepsJudged: SWEEPS_JUDGED }),
		});
		return { okLine: `${found}. ${filed.text}` };
	},
};

if (import.meta.main) runCheck(SPEC);
