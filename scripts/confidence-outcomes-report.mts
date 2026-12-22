#!/usr/bin/env node
// #8423
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import {
	buildReport,
	type Comment,
	type Issue,
	parseHistory,
	parseThread,
	type Register,
	type RegisterHistory,
	type Thread,
} from "./lib/confidence-outcomes.mts";
import { ghGetRetrying, mapLimit } from "./lib/gh.js";
import { gitOrNull } from "./lib/git.js";
import {
	buildCommentsField,
	COMMENTS_PAGE,
	chunksOf,
	parseWholeThread,
	readIssueNodesAsync,
	THREADS_PER_QUERY,
} from "./lib/issue-batch.mts";
import { objectsIn, stringOrEmpty } from "./lib/json-shape.mts";
import { readAdopterRoots } from "./lib/log-reading.js";
import { readOwner } from "./lib/repo-tracker.mts";
import { REGISTER_REL } from "./lib/rulings-paths.mts";

const REGISTER_LOG = [
	"log",
	"origin/main",
	"--reverse",
	"-p",
	"-U0",
	"--format=",
	"--",
	REGISTER_REL,
];
// guess, #8423
const QUERIES_AT_ONCE = 6;

const parseComments = (
	rows: unknown,
	link: "url" | "html_url",
	stamp: "createdAt" | "created_at",
): Comment[] =>
	objectsIn(rows).map((row) => ({
		url: stringOrEmpty(row[link]),
		body: stringOrEmpty(row.body),
		createdAt: stringOrEmpty(row[stamp]),
	}));

async function readLongThread({
	repo,
	number,
}: Issue): Promise<Comment[] | null> {
	const got = await ghGetRetrying(
		`repos/${repo}/issues/${number}/comments?per_page=${COMMENTS_PAGE}`,
	);
	return got.ok ? parseComments(got.out, "html_url", "created_at") : null;
}

function parseBatched(node: unknown): Comment[] | null {
	const nodes = parseWholeThread(node);
	return nodes && parseComments(nodes, "url", "createdAt");
}

interface Batch {
	readonly repo: string;
	readonly numbers: readonly number[];
}

interface Reading {
	readonly threads: Thread[];
	readonly unread: string[];
}

async function readThreads({ repo, numbers }: Batch): Promise<Reading> {
	const reads = await readIssueNodesAsync(repo, numbers, {
		fields: buildCommentsField("url body createdAt"),
		chunk: THREADS_PER_QUERY,
		retry: true,
	});
	const threads: Thread[] = [];
	const unread: string[] = [];
	for (const { number, read } of reads) {
		const issue = { repo, number };
		const comments =
			(read.ok ? parseBatched(read.node) : null) ??
			(await readLongThread(issue));
		if (comments) threads.push(parseThread(issue, comments));
		else unread.push(`${repo}#${number}`);
	}
	return { threads, unread };
}

function readRegisters(): { registers: Register[]; unread: string[] } {
	const registers: Register[] = [];
	const unread: string[] = [];
	for (const [name, root] of readAdopterRoots()) {
		const logPatch = gitOrNull(REGISTER_LOG, { cwd: root });
		if (logPatch === null) unread.push(`${name}'s rulings register`);
		else registers.push({ owner: readOwner(root), logPatch });
	}
	return { registers, unread };
}

function buildBatches(histories: readonly RegisterHistory[]): Batch[] {
	const issues = histories.flatMap((h) => h.rulings.map((r) => r.issue));
	return [...Map.groupBy(issues, (issue) => issue.repo)].flatMap(
		([repo, group]) =>
			chunksOf(
				[...new Set(group.map((issue) => issue.number))],
				THREADS_PER_QUERY,
			).map((numbers) => ({ repo, numbers })),
	);
}

const buildUnreadLine = (unread: readonly string[]): string =>
	`Unread, so missing from every count: ${unread.join("; ")}.`;

export const SPEC: CheckSpec = {
	name: "confidence-outcomes",
	usage: "node confidence-outcomes-report.mts",
	async run(ctx: Ctx) {
		const { registers, unread } = readRegisters();
		const histories = registers.map(parseHistory);
		const batches = buildBatches(histories);
		if (batches.length === 0 && unread.length > 0)
			ctx.broken(buildUnreadLine(unread));
		if (batches.length === 0)
			ctx.skip("no register here holds an answered question to read.");
		const readings = await mapLimit(batches, QUERIES_AT_ONCE, readThreads);
		unread.push(...readings.flatMap((r) => r.unread));
		const threads = readings.flatMap((r) => r.threads);
		if (threads.length === 0) ctx.broken(buildUnreadLine(unread));
		for (const line of buildReport(histories, threads)) ctx.say(line);
		if (unread.length > 0) ctx.say(`\n${buildUnreadLine(unread)}`);
		return {
			okLine: `${registers.length} registers and ${threads.length} issues read.`,
		};
	},
};

if (import.meta.main) runCheck(SPEC);
