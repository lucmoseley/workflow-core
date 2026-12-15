#!/usr/bin/env node
// #8142
import fs from "node:fs";
import path from "node:path";
import store from "./lib/arbiter-store.js";
import { caught } from "./lib/caught.js";
import { spawnRaw } from "./lib/child-spawn.js";
import { parseOrExit } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { configDirFrom } from "./lib/config-dir.js";
import { gitOutcome } from "./lib/git.js";
import { homeDir } from "./lib/home-path.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { originLabel } from "./lib/issue-origin.js";
import { readJsonl } from "./lib/jsonl.js";
import { machineMarkerPath } from "./lib/machine-marker.js";
import { readAdopterCheckouts } from "./lib/refill-repos.js";
import { ensureOriginLabel, readTracker } from "./lib/repo-tracker.js";
import { PAID_REL } from "./lib/rulings-paths.mts";
import {
	isNonePayment,
	type LogRow,
	OUTCOMES,
	type PaidRow,
	type Ports,
	parseVerdict,
	readPaidRows,
	reread,
	rowKey,
	sumUsage,
	ticketTitle,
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
const LAUNCHER = path.join(import.meta.dirname, "claude-child.js");
const MODEL = "sonnet";
// guess, #8142
const JUDGE_BOUND_MS = 180_000;
const LAUNCHER_GRACE_MS = 5000;

const SETTLED = new Set(["holds", "missed", "covered"]);

const logFile = () => machineMarkerPath(LOG_NAME, process.env);
const say = (line: string) => writeFd(1, `${line}\n`);

function readLogged(): Set<string> {
	const rows = readJsonl(logFile())?.rows ?? [];
	return new Set(
		rows.flatMap((r) =>
			SETTLED.has(String(r.outcome)) &&
			typeof r.repo === "string" &&
			typeof r.source === "string" &&
			typeof r.paidAt === "string"
				? [rowKey(r.repo, { source: r.source, at: r.paidAt })]
				: [],
		),
	);
}

function appendLog(row: LogRow) {
	fs.mkdirSync(path.dirname(logFile()), { recursive: true });
	fs.appendFileSync(logFile(), `${JSON.stringify(row)}\n`);
}

function readPaidOnMain(root: string): string | null {
	gitOutcome(["fetch", "--quiet", "origin", "main"], [], root);
	const shown = gitOutcome(["show", `origin/main:${PAID_REL}`], [128], root);
	return shown.ok && shown.out ? shown.out : null;
}

function judge(prompt: string) {
	const r = spawnRaw(
		process.execPath,
		[
			LAUNCHER,
			"judge",
			"--config-dir",
			configDirFrom(process.env.CLAUDE_CONFIG_DIR),
			"--timeout-ms",
			String(JUDGE_BOUND_MS),
			"--model",
			MODEL,
			"--schema",
			JSON.stringify(VERDICT_SCHEMA),
		],
		{
			input: prompt,
			timeout: JUDGE_BOUND_MS + LAUNCHER_GRACE_MS,
			killSignal: "SIGKILL",
		},
	);
	if (r.error || r.status !== 0)
		return {
			why: `the judge exited ${r.status ?? r.signal ?? r.error?.message}: ${r.stderr.trim().split("\n").at(-1) ?? ""}`,
		};
	return parseVerdict(r.stdout);
}

interface Repo {
	name: string;
	tracker: string | null;
	labelled: boolean;
}

function file(repo: Repo, row: PaidRow, body: string): string {
	if (!repo.tracker) throw new Error(`${repo.name} has no tracker`);
	if (!repo.labelled) {
		ensureOriginLabel(ORIGIN, repo.tracker);
		repo.labelled = true;
	}
	const filed = fileOrRefresh({
		title: ticketTitle(row),
		labels: [originLabel(ORIGIN)],
		takes: takesLabel("implement"),
		body,
		repo: repo.tracker,
	});
	return filed.number ? `${repo.tracker}#${filed.number}` : filed.text;
}

const portsFor = (repo: Repo): Ports => ({
	comments: readIssueComments,
	transcript: (session) => {
		const found = findNewestTranscript(store.configDirs(), session);
		return found ? fs.readFileSync(found.file, "utf8") : null;
	},
	judge,
	file: (row, body) => file(repo, row, body),
	now: () => new Date(now()).toISOString(),
});

function rereadRepo(root: string, logged: Set<string>): LogRow[] {
	const repo: Repo = {
		name: path.basename(root),
		tracker: readTracker(root).tracker,
		labelled: false,
	};
	const text = readPaidOnMain(root);
	if (text === null) return [];
	const rows = readPaidRows(text);
	const out: LogRow[] = [];
	for (const row of rows.filter(isNonePayment)) {
		if (logged.has(rowKey(repo.name, row))) continue;
		let read: LogRow;
		try {
			read = reread(repo, row, rows, portsFor(repo));
		} catch (e) {
			read = {
				run: new Date(now()).toISOString(),
				repo: repo.name,
				source: row.source,
				paidAt: row.at,
				session: row.session,
				outcome: "failed",
				detail: caught(e).message,
			};
		}
		appendLog(read);
		say(
			`${read.repo} ${read.source}: ${read.outcome}${read.filed ? ` → ${read.filed}` : ""} — ${read.detail}`,
		);
		out.push(read);
	}
	return out;
}

function main(): 0 | 1 {
	parseOrExit(process.argv.slice(2), { usage: USAGE, flags: {} });
	const logged = readLogged();
	const read = readAdopterCheckouts(homeDir()).included.flatMap((root) =>
		rereadRepo(root, logged),
	);
	const counts = OUTCOMES.map(
		(o) => `${read.filter((r) => r.outcome === o).length} ${o}`,
	).join(", ");
	const total = sumUsage(read.flatMap((r) => (r.usage ? [r.usage] : [])));
	say(
		`Read ${read.length} "none" payment(s): ${counts}. Judge tokens: ${total.inputTokens} in, ${total.cacheWriteTokens} cache write, ${total.cacheReadTokens} cache read, ${total.outputTokens} out; $${total.costUsd.toFixed(4)}. Log: ${logFile()}`,
	);
	return read.some((r) => r.outcome === "failed") ? 1 : 0;
}

process.exitCode = main();
