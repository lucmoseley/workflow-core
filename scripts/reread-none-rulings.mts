#!/usr/bin/env node
// #8142
import fs from "node:fs";
import path from "node:path";
import store from "./lib/arbiter-store.js";
import { parseOrExit } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { spawnJudge } from "./lib/gate-judge-mode.js";
import { gitOutcome } from "./lib/git.js";
import { homeDir } from "./lib/home-path.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { originLabel } from "./lib/issue-origin.js";
import { readJsonl } from "./lib/jsonl.js";
import { machineMarkerPath } from "./lib/machine-marker.js";
import { stampRun } from "./lib/none-reread-stamp.mts";
import { readAdopterCheckouts } from "./lib/refill-repos.js";
import { ensureOriginLabel, readTracker } from "./lib/repo-tracker.js";
import { parsePaidRows } from "./lib/rulings-owed.mts";
import { PAID_REL } from "./lib/rulings-paths.mts";
import {
	type History,
	type LogRow,
	OUTCOMES,
	type Ports,
	parseHistory,
	parseVerdict,
	rereadPaid,
	sumUsage,
	VERDICT_SCHEMA,
} from "./lib/rulings-reread.mts";
import { scriptPath } from "./lib/script-path.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh } from "./lib/tracking-issue.js";
import { findNewestTranscript } from "./lib/transcript.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("reread-none-rulings.mts")}`;
const LOG_NAME = "none-reread.jsonl";
const ORIGIN = "none-reread-script";
const MODEL = "sonnet";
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

function readPaidOnMain(root: string): { text: string } | { fault: string } {
	const fetched = gitOutcome(["fetch", "--quiet", "origin", "main"], [], root);
	if (!fetched.ok)
		return { fault: `fetching origin main failed: ${fetched.why}` };
	const listed = gitOutcome(
		["ls-tree", "--name-only", "origin/main", "--", PAID_REL],
		[],
		root,
	);
	if (!listed.ok) return { fault: `reading origin/main failed: ${listed.why}` };
	if (!listed.out.trim()) return { text: "" };
	const shown = gitOutcome(["show", `origin/main:${PAID_REL}`], [], root);
	return shown.ok
		? { text: shown.out }
		: { fault: `reading ${PAID_REL} failed: ${shown.why}` };
}

function judge(prompt: string) {
	const r = spawnJudge(prompt, {
		boundMs: JUDGE_BOUND_MS,
		env: process.env,
		model: MODEL,
		schema: VERDICT_SCHEMA,
	});
	if (r.error || r.status !== 0)
		return {
			why: `the judge exited ${r.status ?? r.signal ?? r.error?.message}: ${r.stderr.trim().split("\n").at(-1) ?? ""}`,
		};
	return parseVerdict(r.stdout);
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
	judge,
	file: buildFiler(tracker, labelled),
	now: () => new Date(now()).toISOString(),
});

function rereadRepo(
	root: string,
	history: History,
	labelled: Set<string>,
): { rows: LogRow[]; fault: boolean } {
	const name = path.basename(root);
	const paid = readPaidOnMain(root);
	if ("fault" in paid) {
		say(2, `${name}: ${paid.fault}`);
		return { rows: [], fault: true };
	}
	const { tracker } = readTracker(root);
	const rows = rereadPaid(
		{ name, tracker },
		parsePaidRows(paid.text),
		history,
		buildPorts(tracker, labelled),
	);
	for (const row of rows) {
		appendLog(row);
		say(
			1,
			`${row.repo} ${row.source}: ${row.outcome}${row.outcome === "missed" ? ` → ${row.filed}` : ""} — ${row.detail}`,
		);
	}
	return { rows, fault: false };
}

function main(): 0 | 1 {
	parseOrExit(process.argv.slice(2), { usage: USAGE, flags: {} });
	const history = readHistory();
	const labelled = new Set<string>();
	const runs = readAdopterCheckouts(homeDir()).included.map((root) =>
		rereadRepo(root, history, labelled),
	);
	const read = runs.flatMap((r) => r.rows);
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
	if (runs.some((r) => r.fault) || read.some((r) => r.outcome === "failed"))
		return 1;
	stampRun(new Date(now()).toISOString());
	return 0;
}

process.exitCode = main();
