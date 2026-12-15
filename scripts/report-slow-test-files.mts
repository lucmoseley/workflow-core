#!/usr/bin/env node
// #8096
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { judge, judgedNothing, SWEEPS_JUDGED } from "./lib/file-ci-time.js";
import { gh } from "./lib/gh.js";
import { originLabel } from "./lib/issue-origin.js";
import { BUDGET, buildBody, TITLE } from "./lib/slow-test-ticket.mts";
import { FILE_BUDGET_MS } from "./lib/suite-ceiling.js";
import { readSweeps } from "./lib/sweep-reports.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh, openTrackingIssue } from "./lib/tracking-issue.js";

const ORIGIN = originLabel("repo-checks-script");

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
		`**Cleared:** ${none}, so \`scripts/report-slow-test-files.mts\` closes this.`,
	]);
	return `${none}: closed #${open.number}.`;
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
					ctx,
					`no test file's median CI time over its last ${SWEEPS_JUDGED} sweeps is over ${BUDGET}`,
				),
			};
		const found = `${over.length} test file(s) over ${BUDGET}`;
		if (ctx.has("--dry-run")) {
			for (const f of over)
				ctx.say(`  ${Math.round(f.medianSeconds)} s  ${f.file}`);
			return {
				okLine: `${found}: a filing run would file or refresh "${TITLE}".`,
			};
		}
		const filed = fileOrRefresh({
			title: TITLE,
			label: ORIGIN,
			labels: [ORIGIN],
			takes: takesLabel("implement"),
			body: buildBody({ over, runs, sweepsJudged: SWEEPS_JUDGED }),
		});
		return { okLine: `${found}. ${filed.text}` };
	},
};

if (import.meta.main) runCheck(SPEC);
