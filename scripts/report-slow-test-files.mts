#!/usr/bin/env node
// workflow-core#8096
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { readCurrentTimes } from "./lib/current-times.mts";
import {
	judgedNothing,
	judgeSlowFiles,
	SLOW_FILE_RULE,
} from "./lib/file-ci-time.js";
import { ghOpenIssuesWithLabel } from "./lib/gh.js";
import { hostRoot } from "./lib/host-root.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { originLabel } from "./lib/issue-origin.js";
import { stringOrEmpty } from "./lib/json-shape.mts";
import {
	BUDGET,
	buildBody,
	parseListed,
	parseReasons,
	splitByReason,
	TITLE,
} from "./lib/slow-test-ticket.mts";
import { takesLabel } from "./lib/takes-label.js";
import {
	closeCleared,
	fileOrRefresh,
	findTrackingIssuesByPrefix,
} from "./lib/tracking-issue.js";

const ORIGIN = originLabel("repo-checks-script");

const OVER_BUDGET = `over ${BUDGET} in ${SLOW_FILE_RULE.over} of its last ${SLOW_FILE_RULE.readings} runs`;

const TICKET = { title: TITLE, label: ORIGIN };

function readStatedReasons(): ReturnType<typeof parseReasons> {
	const comments = findTrackingIssuesByPrefix(
		{ titlePrefix: TITLE, label: ORIGIN },
		"all",
	)
		.filter((t) => t.title === TITLE)
		.flatMap((t) => readIssueComments("{owner}/{repo}", t.number))
		.sort((a, b) => a.created_at.localeCompare(b.created_at));
	return parseReasons(comments.map((c) => c.body));
}

function readListedFiles(): string[] {
	const ticket = ghOpenIssuesWithLabel(ORIGIN).find((i) => i.title === TITLE);
	return parseListed(stringOrEmpty(ticket?.body));
}

export const SPEC: CheckSpec = {
	name: "slow-test-files",
	usage:
		"node report-slow-test-files.mts [--reports <dir>] [--dry-run] [--json]",
	valueFlags: ["--reports"],
	flags: ["--dry-run"],
	run(ctx: Ctx) {
		const times = readCurrentTimes(ctx, hostRoot());
		const verdict = judgeSlowFiles(times.sweeps);
		if (!verdict.judged) ctx.skip(judgedNothing(verdict.runs));
		const { over } = verdict;
		const short = times.shortOf(SLOW_FILE_RULE.readings);
		ctx.say(
			`${short.length} test file(s) are waiting for ${SLOW_FILE_RULE.readings} readings of their current version, unjudged.`,
		);
		const waiting = readListedFiles().filter(
			(file) => short.includes(file) && !over.some((f) => f.file === file),
		);
		const close = (why: string) => {
			const okLine = closeCleared(TICKET, why, ctx.has("--dry-run"));
			return { okLine };
		};
		if (over.length === 0 && waiting.length === 0)
			return close(`no test file's current version is ${OVER_BUDGET}`);
		const { toCut, excused } = splitByReason(over, readStatedReasons());
		for (const f of excused)
			ctx.say(
				`  ${Math.round(f.medianSeconds)} s  ${f.file}, not to be cut: ${f.reason}`,
			);
		if (toCut.length === 0 && waiting.length === 0)
			return close(
				`each of the ${excused.length} test file(s) over ${BUDGET} has a stated reason (${excused.map((f) => `\`${f.file}\``).join(", ")})`,
			);
		const found = `${toCut.length} test file(s) to cut to ${BUDGET}, ${excused.length} more with a stated reason, ${waiting.length} the ticket lists waiting for readings`;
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
			body: buildBody({ toCut, excused, waiting }),
		});
		return { okLine: `${found}. ${filed.text}` };
	},
};

if (import.meta.main) runCheck(SPEC);
