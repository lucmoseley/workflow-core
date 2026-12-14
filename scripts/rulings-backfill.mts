#!/usr/bin/env node
import path from "node:path";
import { orFallback } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { readHomeRefusal } from "./lib/commit-home.mts";
import { readLedger } from "./lib/delegated-decision.js";
import { readText } from "./lib/file-read.js";
import {
	ghApiSlurp,
	ghIssueListAll,
	ghJson,
	parseErrLine,
	SEARCH_CAP,
} from "./lib/gh.js";
import { repoRoot } from "./lib/git.js";
import { hostRoot, worktreeRoot } from "./lib/host-root.js";
import { parseIssueNumber } from "./lib/issue-number.js";
import { asObject, objectsIn, stringOrEmpty } from "./lib/json-shape.mts";
import {
	backfillPlan,
	type Closed,
	type Comment,
	checkDrafts,
	commentIdOf,
	type DraftRow,
	isDate,
	isMark,
	issueCandidates,
	type LedgerLine,
	ledgerCandidate,
	ledgerInRange,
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
import { reserveIds } from "./lib/rulings-mint.mts";
import {
	planWrite,
	REGISTER_PATHS,
	readTexts,
	type Written,
	writeTexts,
} from "./lib/rulings-write.mts";
import { scriptPath } from "./lib/script-path.js";
import { scriptIo } from "./lib/tracker-ops.js";

const SELF = scriptPath("rulings-backfill.mts");
const CANDIDATES = `node ${SELF} candidates --since <YYYY-MM-DD> [--until <YYYY-MM-DD>] [--limit <n>]`;
const CHECK = `node ${SELF} check <drafts.jsonl>`;
const APPLY = `node ${SELF} apply <drafts.jsonl> --issue <n> [--issues-mark complete|<YYYY-MM-DD>] [--ledger-mark complete|<YYYY-MM-DD>]`;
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
				"--ledger-mark": "value",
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

const buildCommentsQuery = (numbers: readonly number[]) =>
	`query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${numbers
		.map(
			(n) =>
				`n${n}: issue(number: ${n}) { url body author { login } comments(first: ${COMMENTS_PAGE}) { pageInfo { hasNextPage } nodes { url body author { login } } } }`,
		)
		.join(" ")} } }`;

function readChunk(
	repo: string,
	chunk: readonly number[],
): Record<string, unknown> | null {
	const [owner = "", name = ""] = repo.split("/");
	return orFallback(
		() =>
			asObject(
				asObject(
					asObject(
						ghJson([
							"api",
							"graphql",
							"-f",
							`owner=${owner}`,
							"-f",
							`name=${name}`,
							"-f",
							`query=${buildCommentsQuery(chunk)}`,
						]),
					)?.data,
				)?.repository,
			),
		null,
	);
}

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
	for (let i = 0; i < numbers.length; i += ISSUES_PER_QUERY) {
		const chunk = numbers.slice(i, i + ISSUES_PER_QUERY);
		const repoNode = readChunk(repo, chunk);
		for (const n of chunk) {
			const thread =
				graphqlThread(repoNode?.[`n${n}`]) ??
				orFallback(() => readRestThread(repo, n), null);
			if (thread) threads.set(n, thread);
			else unread.push(n);
		}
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

const readCommentBody = (repo: string, id: string) =>
	stringOrEmpty(
		asObject(ghJson(["api", `repos/${repo}/issues/comments/${id}`]))?.body,
	);

function commentBody(l: LedgerLine, tracker: string): string | null {
	const id = commentIdOf(stringOrEmpty(l.comment));
	if (!id) {
		io.warn(`${l.comment} names no comment, so its body was not read.`);
		return null;
	}
	try {
		return readCommentBody(l.repo, id);
	} catch (e) {
		if (l.repo === tracker) {
			io.warn(`${l.comment} was not read (${parseErrLine(e)}).`);
			return null;
		}
		try {
			return readCommentBody(tracker, id);
		} catch (moved) {
			io.warn(
				`${l.comment} was not read under ${l.repo} (${parseErrLine(e)}) or ${tracker} (${parseErrLine(moved)}).`,
			);
			return null;
		}
	}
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
	since: string,
): string {
	if (unread.length > 0)
		return ` Issues ${unread.map((n) => `#${n}`).join(", ")} were not read, so no --issues-mark: re-run once they read.`;
	if (until)
		return " A range with --until moves no watermark until the sweep newer than it has run: apply its marks with that one.";
	return ` Once drafted, apply with --issues-mark ${issuesMark} --ledger-mark ${since}, or complete where the sweep reached the source's start.`;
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
	const host = hostRoot();
	const ledger = ledgerInRange(
		readLedger(repoRoot(host) ?? host).lines,
		since,
		until,
	);
	for (const l of ledger)
		io.out(`${JSON.stringify(ledgerCandidate(l, commentBody(l, repo)))}\n`);
	const issuesMark = swept.mark ?? since;
	const read = `read ${swept.issues.length - unread.length} closed issues back to ${issuesMark} and ${ledger.length} ledger lines back to ${since}${until ? `, up to ${until}` : ""}.`;
	io.warn(
		`${read} Draft each candidate as you judge it: where its class or keys are unclear, re-read its source and settle them, or leave it out.${markHint(unread, until, issuesMark, since)}`,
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
			`${arg} has faults, nothing done:\n${bulleted(faults)}\nA draft row is a register entry without id or status, plus newKeys where it adds a subject key.`,
			2,
		);
	return rows;
}

function check(arg: string): number {
	const rows = loadDrafts(arg);
	const rulings = rows.filter((r) => r.draft.kind === "ruling").length;
	io.out(
		`${arg} checks clean: ${rulings} ruling and ${rows.length - rulings} delegated drafts.\n`,
	);
	return 0;
}

function commit(root: string, w: Written, issue: number): void {
	const subject = `Back-fill the rulings register: ${w.ids.length} entries (#${issue})`;
	const done = commitRulings(root, subject, REGISTER_PATHS);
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
	marks: { issues: string; ledger: string };
	issue: number;
}

function applyArgs(flags: Flags): ApplyArgs {
	const faults: string[] = [];
	const marks = {
		issues: text(flags, "--issues-mark"),
		ledger: text(flags, "--ledger-mark"),
	};
	for (const [source, mark] of Object.entries(marks))
		if (mark && !isMark(mark))
			faults.push(`--${source}-mark must be complete or YYYY-MM-DD`);
	if (!marks.issues && !marks.ledger)
		faults.push("give --issues-mark, --ledger-mark or both");
	const issue = parseIssueNumber(text(flags, "--issue"));
	if (issue === null) faults.push("--issue <n> names the sweep's ticket");
	if (faults.length > 0 || issue === null)
		return io.fail(
			`refused, nothing written:\n${bulleted(faults)}\nusage: ${APPLY}`,
			2,
		);
	return { marks, issue };
}

function apply(arg: string, flags: Flags): number {
	const { marks, issue } = applyArgs(flags);
	const rows = loadDrafts(arg);
	const root = worktreeRoot();
	const refused = readHomeRefusal(root);
	if (refused !== null) io.fail(refused, 2);
	const plan = backfillPlan(rows, {
		...(marks.issues ? { issues: marks.issues } : {}),
		...(marks.ledger ? { ledger: marks.ledger } : {}),
	});
	const w = planWrite(readTexts(root), plan, issue, reserveIds(issue, root));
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
