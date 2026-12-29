#!/usr/bin/env node
// #8142
import fs from "node:fs";
import path from "node:path";
import store from "./lib/arbiter-store.js";
import { readJobRow } from "./lib/burn-mode.js";
import { parseOrExit } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { spawnJudge } from "./lib/gate-judge-mode.js";
import { ghApiSlurp } from "./lib/gh.js";
import { gitOutcome } from "./lib/git.js";
import { homeDir } from "./lib/home-path.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { originLabel } from "./lib/issue-origin.js";
import { objectsOrThrow } from "./lib/json-shape.mts";
import { readJsonl } from "./lib/jsonl.js";
import { machineMarkerPath } from "./lib/machine-marker.js";
import { stampRun } from "./lib/none-reread-stamp.mts";
import { readPostedComments } from "./lib/posted-comments.mts";
import { readAdopterCheckouts } from "./lib/refill-repos.js";
import { ensureOriginLabel, readTracker } from "./lib/repo-tracker.mts";
import { foldedFaults, parseRegister } from "./lib/rulings.mts";
import { parsePaidRows } from "./lib/rulings-owed.mts";
import { KEYS_REL, PAID_REL, REGISTER_REL } from "./lib/rulings-paths.mts";
import {
	type History,
	type LogRow,
	OUTCOMES,
	type Ports,
	parseHistory,
	parseJudgeReply,
	type RepoRegister,
	rereadPaid,
	sumUsage,
	type TrackerHit,
	type UnreadRegister,
} from "./lib/rulings-reread.mts";
import { scriptPath } from "./lib/script-path.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh } from "./lib/tracking-issue.js";
import { findNewestTranscript } from "./lib/transcript.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("reread-none-rulings.mts")}`;
const LOG_NAME = "none-reread.jsonl";
const ORIGIN = "none-reread-script";
// guess, #8142
const JUDGE_BOUND_MS = 180_000;

const logFile = () => machineMarkerPath(LOG_NAME, process.env);
const say = (fd: 1 | 2, line: string) => writeFd(fd, `${line}\n`);

const readHistory = (): History =>
	parseHistory(readJsonl(logFile())?.rows ?? []);

function appendLog(row: LogRow) {
	fs.mkdirSync(path.dirname(logFile()), { recursive: true });
	fs.appendFileSync(logFile(), `${JSON.stringify(row)}\n`);
}

type Shown = { text: string } | { fault: string };

function showOnMain(root: string, rel: string): Shown {
	const listed = gitOutcome(
		["ls-tree", "--name-only", "origin/main", "--", rel],
		[],
		root,
	);
	if (!listed.ok) return { fault: `reading origin/main failed: ${listed.why}` };
	if (!listed.out.trim()) return { text: "" };
	const shown = gitOutcome(["show", `origin/main:${rel}`], [], root);
	return shown.ok
		? { text: shown.out }
		: { fault: `reading ${rel} failed: ${shown.why}` };
}

interface OnMain {
	paid: string;
	register: string;
	keys: string;
}

function readOnMain(root: string): OnMain | { fault: string } {
	const fetched = gitOutcome(["fetch", "--quiet", "origin", "main"], [], root);
	if (!fetched.ok)
		return { fault: `fetching origin main failed: ${fetched.why}` };
	const paid = showOnMain(root, PAID_REL);
	if ("fault" in paid) return paid;
	const register = showOnMain(root, REGISTER_REL);
	if ("fault" in register) return register;
	const keys = showOnMain(root, KEYS_REL);
	if ("fault" in keys) return keys;
	return { paid: paid.text, register: register.text, keys: keys.text };
}

function judge(prompt: string, schema: object) {
	const r = spawnJudge(prompt, {
		boundMs: JUDGE_BOUND_MS,
		env: process.env,
		...readJobRow(),
		schema,
	});
	if (r.error || r.status !== 0)
		return {
			why: `the judge exited ${r.status ?? r.signal ?? r.error?.message}: ${r.stderr.trim().split("\n").at(-1) ?? ""}`,
		};
	return parseJudgeReply(r.stdout);
}

// 256 at most: https://docs.github.com/en/rest/search/search#limitations-on-query-length
const PHRASE_CHARS = 200;

function searchTrackers(
	phrase: string,
	trackers: readonly string[],
): TrackerHit[] {
	const words = phrase.replaceAll('"', " ").slice(0, PHRASE_CHARS + 1);
	const cut =
		words.length > PHRASE_CHARS
			? words.slice(0, words.lastIndexOf(" "))
			: words;
	const q = `"${cut}" is:issue (${trackers.map((t) => `repo:${t}`).join(" OR ")})`;
	return objectsOrThrow(
		ghApiSlurp([
			...["-X", "GET", "search/issues", "-f", `q=${q}`],
			...["-f", "advanced_search=true"],
		]),
		"the tracker search",
	)
		.flatMap((page) => objectsOrThrow(page.items, "the tracker search"))
		.map((i) => ({
			repo: String(i.repository_url ?? "")
				.split("/")
				.slice(-2)
				.join("/"),
			issue: Number(i.number),
			body: String(i.body ?? ""),
		}));
}

const buildFiler =
	(tracker: string | null, labelled: Set<string>): Ports["file"] =>
	(_row, title, body) => {
		if (!tracker) throw new Error("its repo has no tracker");
		if (!labelled.has(tracker)) {
			ensureOriginLabel(ORIGIN, tracker);
			labelled.add(tracker);
		}
		const filed = fileOrRefresh({
			title,
			labels: [originLabel(ORIGIN)],
			takes: takesLabel("implement"),
			body,
			repo: tracker,
		});
		return filed.number ? `${tracker}#${filed.number}` : filed.text;
	};

const buildPorts = (tracker: string | null, labelled: Set<string>): Ports => ({
	comments: readIssueComments,
	transcript: (session) => {
		const found = findNewestTranscript(store.configDirs(), session);
		return found ? fs.readFileSync(found.file, "utf8") : null;
	},
	posted: readPostedComments,
	search: searchTrackers,
	judge,
	file: buildFiler(tracker, labelled),
	now: () => new Date(now()).toISOString(),
});

interface PushedRepo extends RepoRegister {
	paid: string;
	malformed: boolean;
}

function readRepo(root: string): PushedRepo | UnreadRegister {
	const name = path.basename(root);
	const { tracker } = readTracker(root);
	const read = readOnMain(root);
	if ("fault" in read) {
		say(2, `${name}: ${read.fault}`);
		return { name, tracker, fault: read.fault };
	}
	const reg = parseRegister(read.register, read.keys);
	const malformed = reg.faults.length > 0;
	if (malformed)
		say(
			2,
			`${name}: its register on origin/main is malformed, so only its well-formed entries are checked: ${foldedFaults(reg, "malformed").join("; ")}`,
		);
	return { name, tracker, paid: read.paid, binding: reg.entries, malformed };
}

function rereadRepo(
	repo: PushedRepo,
	all: readonly (PushedRepo | UnreadRegister)[],
	history: History,
	labelled: Set<string>,
): LogRow[] {
	const { name, tracker, binding } = repo;
	const elsewhere = all.filter((o) => o !== repo);
	const rows = rereadPaid(
		{ name, tracker, binding, elsewhere },
		parsePaidRows(repo.paid),
		history,
		buildPorts(tracker, labelled),
	);
	for (const row of rows) {
		appendLog(row);
		say(
			1,
			`${row.repo} ${row.source}: ${row.outcome}${row.outcome === "missed" ? ` → ${row.filed}` : ""}${row.outcome === "held" ? ` by ${row.entry}` : ""} — ${row.detail}`,
		);
	}
	return rows;
}

function main(): 0 | 1 {
	parseOrExit(process.argv.slice(2), { usage: USAGE, flags: {} });
	const history = readHistory();
	const labelled = new Set<string>();
	const repos = readAdopterCheckouts(homeDir()).included.map(readRepo);
	const read = repos.flatMap((r) =>
		"fault" in r ? [] : rereadRepo(r, repos, history, labelled),
	);
	const counts = OUTCOMES.map(
		(o) => `${read.filter((r) => r.outcome === o).length} ${o}`,
	).join(", ");
	const total = sumUsage(
		read.flatMap((r) => ("usage" in r && r.usage ? [r.usage] : [])),
	);
	say(
		1,
		`Read ${read.length} "none" payment(s): ${counts}. Judge tokens: ${total.inputTokens} in, ${total.cacheWriteTokens} cache write, ${total.cacheReadTokens} cache read, ${total.outputTokens} out; $${total.costUsd.toFixed(4)}. Log: ${logFile()}`,
	);
	if (
		repos.some((r) => "fault" in r || r.malformed) ||
		read.some((r) => r.outcome === "failed")
	)
		return 1;
	stampRun();
	return 0;
}

process.exitCode = main();
