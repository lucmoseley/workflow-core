#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sessionDirs } from "./lib/arbiter-core.js";
import { caught } from "./lib/caught.js";
import { now as clockNow } from "./lib/check.js";
import {
	CHILD_TIMEOUT_MS,
	NO_TIMEOUT,
	spawnOrThrow,
} from "./lib/child-spawn.js";
import {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} from "./lib/cli-args.js";
import {
	type ClosedIssue,
	readOwnClosed,
	type Window,
	windowOf,
} from "./lib/closed-issues.mts";
import { parseFeltIn } from "./lib/felt-in.mts";
import { dataOrThrow, readJson } from "./lib/file-read.js";
import { readBlobText } from "./lib/git-blob-text.mts";
import { worktreeRoot } from "./lib/host-root.js";
import { readJsonl } from "./lib/jsonl.js";
import { DATASET as LAPSE, parseRows } from "./lib/lapse-check.mts";
import { mainCheckout } from "./lib/main-checkout.js";
import {
	CORE_REPO,
	type PluginRepo,
	readPluginRepos,
} from "./lib/plugin-repos.mts";
import {
	type BalanceRow,
	judgeBalance,
	parseIdleWork,
	parseStates,
	STATES,
} from "./lib/repo-balance.mts";
import {
	buildGainRow,
	buildGainText,
	DATASET,
	daysSinceNewest,
	parseClaims,
	parseGainRows,
	READING_DAYS,
	type ReadingRow,
	type SeatRow,
} from "./lib/repo-gain.mts";
import { readSessionUse, readTypedPrompts } from "./lib/repo-gain-reads.mts";
import {
	drawTickets,
	findPurpose,
	type GoalMarks,
	type GoalSample,
	joinMarks,
	parseSample,
	SAMPLE_SIZE,
} from "./lib/repo-goal.mts";
import { scriptPath } from "./lib/script-path.js";
import { isStale, readSeats } from "./lib/seat-utilisation.js";
import { parseInstant } from "./lib/window-arg.mts";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("measure-repo-gain.mts")} --draw [--if-due] [--now <iso>] [--root <dir>]
       node ${scriptPath("measure-repo-gain.mts")} --sample <file> --marks <file> [--write] [--now <iso>] [--claims <file>] [--root <dir>]
  Reads what workflow-core and each repo that runs it on this machine did over ${READING_DAYS} days, and prints each repo's last three readings. The reading takes over 10 minutes: run it in the background.
  --draw    print, as JSON, each repo's purpose line and ${SAMPLE_SIZE} of its closed tickets drawn at random, or all where it closed fewer; a repo with no purpose line is named on stderr and left out
  --if-due  draw only where the newest row is ${READING_DAYS} days old, or there is none
  --sample  the file --draw printed to; its window must be the reading's
  --marks   {"<repo>": {"<n>": "step"|"support"|"neither"}}, a mark for every ticket drawn
  --write   append this reading, a row per repo, one for the seats and one for the balance, to ${DATASET}
  --now     the reading instant (default: WFC_NOW, else the clock); the window is the ${READING_DAYS} whole UTC days before it
  --claims  rows claim_to_close.py already wrote for that window, in place of a fresh extract
  --root    the workflow-core checkout whose ${DATASET} and ${LAPSE} are read, and the rows written (default: the checkout it runs in)
Exit: 0 drawn or read, or not due; 2 refused; 3 a tracker, a dataset, the sample, the marks or the claim rows unread, or the window's reading already written; nothing written`;

const READING_FLAGS = ["--sample", "--marks", "--claims", "--write"];

function extractClaims(window: Window, out: string): void {
	const script = path.join(import.meta.dirname, "claim_to_close.py");
	spawnOrThrow(
		"python3",
		[script, "--since", window.start, "--until", window.end, "--out", out],
		{
			encoding: "utf8",
			stdio: ["ignore", "ignore", "pipe"],
			timeout: NO_TIMEOUT,
		},
	);
}

function readClaims(file: string) {
	const read = readJsonl(file);
	if (read === null) throw new Error(`${file}: no such file`);
	if (read.bad.length > 0)
		throw new Error(`${file}: lines ${read.bad.join(", ")} are not JSON`);
	return parseClaims(read.rows, file);
}

function readFreshClaims(window: Window) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-gain-"));
	try {
		const out = path.join(dir, "claims.jsonl");
		extractClaims(window, out);
		return readClaims(out);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function readSeatRow(date: string, nowMs: number): SeatRow {
	return {
		kind: "seats",
		date,
		seats: readSeats(nowMs, sessionDirs()).map((s) => ({
			dir: s.dir,
			sevenDay: s.effective,
			stale: isStale(s),
		})),
	};
}

function readBalance(
	root: string,
	repos: PluginRepo[],
	reading: { date: string; coreShare: number | null },
): BalanceRow {
	const what = "check-idle-efforts.js";
	const script = path.join(import.meta.dirname, what);
	const report: unknown = JSON.parse(
		spawnOrThrow(process.execPath, [script, "--json"], {
			encoding: "utf8",
			timeout: CHILD_TIMEOUT_MS,
		}),
	);
	return judgeBalance({
		...reading,
		states: parseStates(dataOrThrow(readJson(path.join(root, STATES))), STATES),
		work: parseIdleWork(
			report,
			new Map(repos.map((r) => [r.tracker, r.repo])),
			what,
		),
	});
}

function countFelt(core: ClosedIssue[]): Map<string, number> {
	const felt = Map.groupBy(core, (i) => parseFeltIn(i.body));
	return new Map(
		[...felt].flatMap(([repo, issues]) =>
			repo === null ? [] : [[repo, issues.length]],
		),
	);
}

const readRepos = (root: string, window: Window) =>
	readPluginRepos(root).map((r) => ({
		...r,
		root: mainCheckout(r.root) ?? r.root,
		closed: readOwnClosed(r.tracker, window),
	}));

function drawRepo(r: PluginRepo & { closed: ClosedIssue[] }) {
	if (r.closed.length === 0) return [];
	const purpose = findPurpose(readBlobText("origin/main", "CLAUDE.md", r.root));
	if (purpose === null) {
		writeFd(
			2,
			`${r.repo}: not drawn: CLAUDE.md on origin/main has no line under ## Project\n`,
		);
		return [];
	}
	return [{ repo: r.repo, purpose, tickets: drawTickets(r.closed) }];
}

function drawSample(root: string, nowMs: number): GoalSample {
	const window = windowOf(nowMs, READING_DAYS);
	return {
		window: { start: window.start, end: window.end },
		repos: readRepos(root, window).flatMap(drawRepo),
	};
}

interface ReadingFiles {
	sample: string;
	marks: string;
	claims: string | undefined;
}

function readGoals(
	files: ReadingFiles,
	window: Window,
): Map<string, GoalMarks> {
	const sample = parseSample(dataOrThrow(readJson(files.sample)), files.sample);
	if (sample.window.end !== window.end)
		throw new Error(
			`${files.sample}: drawn for the window to ${sample.window.end}, not ${window.end}; pass --now ${sample.window.end}`,
		);
	return joinMarks(sample, dataOrThrow(readJson(files.marks)), files.marks);
}

function readGain(
	root: string,
	nowMs: number,
	files: ReadingFiles,
): ReadingRow[] {
	const window = windowOf(nowMs, READING_DAYS);
	const goals = readGoals(files, window);
	const date = window.end.slice(0, 10);
	const span = {
		fromMs: Date.parse(window.start),
		toMs: Date.parse(window.end),
	};
	const lapseFile = path.join(root, LAPSE);
	const lapse = parseRows(readJsonl(lapseFile)?.rows, lapseFile);
	const repos = readRepos(root, window);
	const felt = countFelt(repos.find((r) => r.repo === CORE_REPO)?.closed ?? []);
	const claims =
		files.claims === undefined
			? readFreshClaims(window)
			: readClaims(files.claims);
	const prompts = readTypedPrompts(repos, span, sessionDirs());
	const use = readSessionUse(repos, span, sessionDirs());
	if (use.unpriced > 0)
		writeFd(2, `${use.unpriced} requests are on a model with no list price\n`);
	const badLines = use.badLines + prompts.badLines;
	if (badLines > 0) writeFd(2, `${badLines} log lines are not JSON\n`);
	for (const name of felt.keys())
		if (!repos.some((r) => r.repo === name))
			writeFd(2, `felt in ${name}: no repo here has that name\n`);
	for (const dir of use.unread) writeFd(2, `transcripts unread: ${dir}\n`);
	const rows = repos.map((r) => {
		const newest = lapse.findLast((l) => l.repo === r.repo);
		return buildGainRow({
			repo: r.repo,
			tracker: r.tracker,
			date,
			window,
			closed: r.closed.length,
			claims,
			goal: goals.get(r.repo) ?? null,
			use: use.byRepo.get(r.repo) ?? { usd: 0, hours: 0, rounds: 0 },
			total: use.total,
			prompts: prompts.byRepo.get(r.repo) ?? 0,
			feltHere: felt.get(r.repo) ?? 0,
			quality:
				newest === undefined
					? null
					: {
							date: newest.date,
							per100: newest.per100,
							standing: newest.standing,
						},
		});
	});
	const coreShare = rows.find((r) => r.repo === CORE_REPO)?.hoursShare ?? null;
	return [
		...rows,
		readSeatRow(date, nowMs),
		readBalance(root, repos, { date, coreShare }),
	];
}

type Ask =
	| { kind: "draw"; onlyIfDue: boolean }
	| { kind: "read"; files: ReadingFiles; isWritten: boolean }
	| { kind: "fault"; message: string };

function parseAsk(flags: Parameters<typeof flagValue>[0]): Ask {
	const onlyIfDue = "--if-due" in flags;
	if ("--draw" in flags)
		return READING_FLAGS.some((f) => f in flags)
			? {
					kind: "fault",
					message: `--draw takes none of ${READING_FLAGS.join(", ")}`,
				}
			: { kind: "draw", onlyIfDue };
	if (onlyIfDue) return { kind: "fault", message: "--if-due goes with --draw" };
	const sample = flagValue(flags, "--sample");
	const marks = flagValue(flags, "--marks");
	if (sample === undefined || marks === undefined)
		return { kind: "fault", message: "a reading needs --sample and --marks" };
	return {
		kind: "read",
		files: { sample, marks, claims: flagValue(flags, "--claims") },
		isWritten: "--write" in flags,
	};
}

function main(): number {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--draw": "boolean",
			"--sample": "value",
			"--marks": "value",
			"--if-due": "boolean",
			"--write": "boolean",
			"--now": "value",
			"--claims": "value",
			"--root": "value",
		},
	});
	const root = path.resolve(flagValue(flags, "--root") ?? worktreeRoot());
	const now = flagValue(flags, "--now");
	const nowMs = now === undefined ? clockNow() : parseInstant(now);
	if (nowMs === null)
		return exitWith(usageRefusal(USAGE, "--now is not a date"));
	const ask = parseAsk(flags);
	if (ask.kind === "fault") return exitWith(usageRefusal(USAGE, ask.message));
	const dataset = path.join(root, DATASET);
	try {
		const past = parseGainRows(readJsonl(dataset)?.rows, dataset);
		if (ask.kind === "draw") {
			const age = daysSinceNewest(past, nowMs);
			const isDue = age === null || age >= READING_DAYS;
			writeFd(
				1,
				ask.onlyIfDue && !isDue
					? `Not due: the newest reading is ${age} days old, under ${READING_DAYS}.\n`
					: `${JSON.stringify(drawSample(root, nowMs), null, "\t")}\n`,
			);
			return 0;
		}
		const date = windowOf(nowMs, READING_DAYS).end.slice(0, 10);
		if (ask.isWritten && past.some((r) => r.date === date))
			throw new Error(`${dataset} already holds the reading of ${date}`);
		const rows = readGain(root, nowMs, ask.files);
		if (ask.isWritten)
			fs.appendFileSync(
				dataset,
				rows.map((r) => `${JSON.stringify(r)}\n`).join(""),
			);
		writeFd(1, buildGainText([...past, ...rows]));
		return 0;
	} catch (e) {
		writeFd(2, `measure-repo-gain: not read: ${caught(e).message}\n`);
		return 3;
	}
}

if (import.meta.main) process.exitCode = main();
