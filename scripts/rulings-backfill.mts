#!/usr/bin/env node
import path from "node:path";
import { orFallback } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { readHomeRefusal } from "./lib/commit-home.mts";
import { readText } from "./lib/file-read.js";
import { ghApiSlurp, ghIssueListAll, ghJson, SEARCH_CAP } from "./lib/gh.js";
import { worktreeRoot } from "./lib/host-root.js";
import { readIssueNodes } from "./lib/issue-batch.mts";
import { parseIssueNumber } from "./lib/issue-number.js";
import { asObject, objectsIn, stringOrEmpty } from "./lib/json-shape.mts";
import {
	backfillPlan,
	type Closed,
	type Comment,
	checkDrafts,
	type DraftRow,
	isDate,
	isMark,
	issueCandidates,
	readDrafts,
	sweepOrder,
} from "./lib/rulings-backfill.mts";
import {
	bulleted,
	commitRulings,
	type Flags,
	halfDone,
	flagText as text,
} from "./lib/rulings-cli.mts";
import { reservePastPostedIds } from "./lib/rulings-mint.mts";
import {
	planWrite,
	readTexts,
	type Written,
	writeTexts,
	writtenPaths,
} from "./lib/rulings-write.mts";
import { scriptPath } from "./lib/script-path.js";
import { scriptIo } from "./lib/tracker-ops.js";

const SELF = scriptPath("rulings-backfill.mts");
const CANDIDATES = `node ${SELF} candidates --since <YYYY-MM-DD> [--until <YYYY-MM-DD>] [--limit <n>]`;
const CHECK = `node ${SELF} check <drafts.jsonl>`;
const APPLY = `node ${SELF} apply <drafts.jsonl> --issue <n> --issues-mark complete|<YYYY-MM-DD>`;
const USAGE = `usage:\n  ${CANDIDATES}\n  ${CHECK}\n  ${APPLY}`;

const SPEC = {
	usage: USAGE,
	commands: {
		candidates: {
			usage: `usage: ${CANDIDATES}`,
			flags: { "--since": "value", "--until": "value", "--limit": "value" },
		},
		check: { usage: `usage: ${CHECK}`, min: 1, max: 1 },
		apply: {
			usage: `usage: ${APPLY}`,
			flags: {
				"--issue": "value",
				"--issues-mark": "value",
			},
			min: 1,
			max: 1,
		},
	},
} as const;

const io = scriptIo("rulings-backfill");

// GraphQL first must be 1-100: https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#node-limit
const COMMENTS_PAGE = 100;
// guess, workflow-core#7738
const ISSUES_PER_QUERY = 25;

const fromRest = (c: Record<string, unknown>): Comment => ({
	url: stringOrEmpty(c.html_url),
	author: stringOrEmpty(asObject(c.user)?.login),
	body: stringOrEmpty(c.body),
});

const fromGraphql = (c: Record<string, unknown>): Comment => ({
	url: stringOrEmpty(c.url),
	author: stringOrEmpty(asObject(c.author)?.login),
	body: stringOrEmpty(c.body),
});

function readRestThread(repo: string, n: number): Comment[] {
	const issue = asObject(ghJson(["api", `repos/${repo}/issues/${n}`]));
	if (!issue) throw new Error(`issue ${n} answered no object`);
	return [
		{ ...fromRest(issue), issueBody: true },
		...objectsIn(ghApiSlurp([`repos/${repo}/issues/${n}/comments`])).map(
			fromRest,
		),
	];
}

const COMMENT_FIELDS = `url body author { login } comments(first: ${COMMENTS_PAGE}) { pageInfo { hasNextPage } nodes { url body author { login } } }`;

function graphqlThread(node: unknown): Comment[] | null {
	const issue = asObject(node);
	const comments = asObject(issue?.comments);
	if (!issue || asObject(comments?.pageInfo)?.hasNextPage !== false)
		return null;
	return [
		{ ...fromGraphql(issue), issueBody: true },
		...objectsIn(comments?.nodes).map(fromGraphql),
	];
}

function readThreads(
	repo: string,
	numbers: readonly number[],
): { threads: Map<number, Comment[]>; unread: number[] } {
	const threads = new Map<number, Comment[]>();
	const unread: number[] = [];
	const reads = readIssueNodes(repo, numbers, {
		fields: COMMENT_FIELDS,
		chunk: ISSUES_PER_QUERY,
	});
	for (const { number: n, read } of reads) {
		const thread =
			(read.ok ? graphqlThread(read.node) : null) ??
			orFallback(() => readRestThread(repo, n), null);
		if (thread) threads.set(n, thread);
		else unread.push(n);
	}
	return { threads, unread };
}

function closedIssues(
	repo: string,
	since: string,
	until: string | null,
): Closed[] {
	return objectsIn(
		ghIssueListAll("closed issues", [
			"--repo",
			repo,
			"--state",
			"closed",
			"--search",
			`closed:${since}..${until ?? "*"}`,
			"--json",
			"number,closedAt",
		]),
	).map((r) => ({
		number: Number(r.number),
		closedAt: stringOrEmpty(r.closedAt),
	}));
}

function rangeOf(flags: Flags) {
	const since = text(flags, "--since");
	const until = text(flags, "--until") || null;
	const limitText = text(flags, "--limit");
	const limit = limitText ? Number(limitText) : null;
	const faults = [
		...(isDate(since) ? [] : ["--since must be YYYY-MM-DD"]),
		...(until === null || isDate(until) ? [] : ["--until must be YYYY-MM-DD"]),
		...(limit === null || (Number.isInteger(limit) && limit > 0)
			? []
			: ["--limit must be a whole number above 0"]),
	];
	if (faults.length > 0)
		io.fail(`refused:\n${bulleted(faults)}\nusage: ${CANDIDATES}`, 2);
	return { since, until, limit };
}

function markHint(
	unread: readonly number[],
	until: string | null,
	issuesMark: string,
): string {
	if (unread.length > 0)
		return ` Issues ${unread.map((n) => `#${n}`).join(", ")} were not read, so no --issues-mark: re-run once they read.`;
	if (until)
		return " A range with --until moves no watermark until the sweep newer than it has run: apply its marks with that one.";
	return ` Once drafted, apply with --issues-mark ${issuesMark}, or complete where the sweep reached the source's start.`;
}

function candidates(flags: Flags): number {
	const { since, until, limit } = rangeOf(flags);
	const repo = io.trackerOrFail();
	const closed = closedIssues(repo, since, until);
	if (closed.length >= SEARCH_CAP)
		io.fail(
			`refused: ${closed.length} closed issues in the range reach search's ${SEARCH_CAP}-result cap. Sweep newest first: a later --since with no --until, then the older range with --until set to that date.`,
			2,
		);
	const swept = sweepOrder(closed, limit);
	const { threads, unread } = readThreads(
		repo,
		swept.issues.map((i) => i.number),
	);
	for (const { number } of swept.issues)
		for (const c of issueCandidates(repo, number, threads.get(number) ?? []))
			io.out(`${JSON.stringify(c)}\n`);
	const issuesMark = swept.mark ?? since;
	const read = `read ${swept.issues.length - unread.length} closed issues back to ${issuesMark}${until ? `, up to ${until}` : ""}.`;
	io.warn(
		`${read} Draft each candidate as you judge it: where its words-kind, pick or keys are unclear, re-read its source and settle them, or leave it out.${markHint(unread, until, issuesMark)}`,
	);
	return 0;
}

function loadDrafts(arg: string): DraftRow[] {
	const r = readText(path.resolve(arg));
	if (r.state !== "read")
		io.fail(
			`${arg} could not be read${r.state === "unreadable" ? `: ${r.message}` : ""}.`,
			2,
		);
	const read = r.state === "read" ? r.data : "";
	const { rows, faults } = readDrafts(read);
	const texts = readTexts(worktreeRoot());
	faults.push(...checkDrafts(texts, rows));
	if (faults.length > 0)
		io.fail(
			`${arg} has faults, nothing done:\n${bulleted(faults)}\nA draft row is a register entry without an id, plus newKeys where it adds a subject key.`,
			2,
		);
	return rows;
}

function check(arg: string): number {
	const rows = loadDrafts(arg);
	io.out(`${arg} checks clean: ${rows.length} ruling drafts.\n`);
	return 0;
}

function commit(root: string, w: Written, issue: number): void {
	const subject = `Back-fill the rulings register: ${w.ids.length} entries (#${issue})`;
	const done = commitRulings(root, subject, writtenPaths(w.texts));
	if (!done.ok)
		io.fail(
			halfDone(
				`the register (${w.ids.join(", ") || "the watermark"})`,
				done,
				`#${issue}`,
			),
			1,
		);
	io.out(`Committed: ${subject}.\n`);
}

interface ApplyArgs {
	mark: string;
	issue: number;
}

function applyArgs(flags: Flags): ApplyArgs {
	const faults: string[] = [];
	const mark = text(flags, "--issues-mark");
	if (!isMark(mark))
		faults.push("--issues-mark must be complete or YYYY-MM-DD");
	const issue = parseIssueNumber(text(flags, "--issue"));
	if (issue === null) faults.push("--issue <n> names the sweep's ticket");
	if (faults.length > 0 || issue === null)
		return io.fail(
			`refused, nothing written:\n${bulleted(faults)}\nusage: ${APPLY}`,
			2,
		);
	return { mark, issue };
}

function apply(arg: string, flags: Flags): number {
	const { mark, issue } = applyArgs(flags);
	const rows = loadDrafts(arg);
	const root = worktreeRoot();
	const refused = readHomeRefusal(root);
	if (refused !== null) io.fail(refused, 2);
	const plan = backfillPlan(rows, { issues: mark });
	const w = planWrite(
		readTexts(root),
		plan,
		issue,
		reservePastPostedIds(issue, root, io.trackerOrFail),
	);
	if ("faults" in w)
		return io.fail(`refused, nothing written:\n${bulleted(w.faults)}`, 2);
	writeTexts(root, w.texts);
	io.out(
		`Wrote ${w.ids.join(", ") || "no entries"} and moved the watermark.\n`,
	);
	commit(root, w, issue);
	return 0;
}

function main(): number {
	const parsed = parseOrCode(process.argv.slice(2), SPEC);
	if (typeof parsed === "number") return parsed;
	const flags: Flags = { ...parsed.flags };
	const [arg = ""] = parsed.positionals;
	if (parsed.command === "candidates") return candidates(flags);
	if (parsed.command === "check") return check(arg);
	return apply(arg, flags);
}

process.exitCode = main();
