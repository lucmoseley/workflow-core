#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { caught } from "./lib/caught.js";
import { now as clockNow } from "./lib/check.js";
import {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} from "./lib/cli-args.js";
import {
	type ClosedIssue,
	readOwnClosed,
	windowOf,
	withCauseComments,
} from "./lib/closed-issues.mts";
import { dataOrThrow, readJson, readText } from "./lib/file-read.js";
import { worktreeRoot } from "./lib/host-root.js";
import { objectOrThrow } from "./lib/json-shape.mts";
import { parseJsonl, readJsonl } from "./lib/jsonl.js";
import {
	buildCandidatesText,
	buildPoolRow,
	buildRow,
	buildRowText,
	CUTS,
	type Cut,
	carriedVerdicts,
	countBugs,
	DATASET,
	filterCandidates,
	firstReading,
	LONG_RUN_DAYS,
	mergeVerdicts,
	POOL,
	POOL_UNDER,
	parseCuts,
	parseRows,
	parseVerdicts,
	type Row,
	rateOf,
	shasOfLog,
	type Verdict,
	WINDOW_DAYS,
} from "./lib/lapse-check.mts";
import { newestLimits, parseRecord, RECORD } from "./lib/machinery-rescore.mts";
import {
	CORE_REPO,
	type PluginRepo,
	readPinnedReleaseTime,
	readPluginRepos,
} from "./lib/plugin-repos.mts";
import { scriptPath } from "./lib/script-path.js";
import { parseInstant } from "./lib/window-arg.mts";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("measure-lapse-check.mts")} [--now <iso>] [--classified <file> [--write]] [--json] [--root <dir>]
  Reads workflow-core and each repo that runs it on this machine; a repo that closed under ${POOL_UNDER} tickets is judged in the pool, its candidates listed over ${LONG_RUN_DAYS} days.
  --now         the reading instant (default: WFC_NOW, else the clock); the window is the ${WINDOW_DAYS} whole UTC days before it
  --classified  {"<repo>": {"<n>": {"escape": true|false, "founderReaching": bool, "outsideVisible": bool}}} for each candidate no earlier row of that repo classified (it may re-classify one): print the rates and readings
  --write       with --classified, append a row per repo, and the pool's, to ${DATASET}; a repo with a row for that date is left out
  --json        the candidates, or the rows, as JSON
  --root        the workflow-core checkout whose ${CUTS}, ${RECORD} and dataset are read, and the rows written (default: the checkout it runs in)
Exit: 0 read (an absent ${CUTS} counts as no cuts and a shadow log not yet written as no commits; a log on another machine reads as untraced); 1 a present shadow log unread; 2 refused; 3 a tracker, ${CUTS}, ${RECORD}, the dataset or the verdicts unread, nothing measured`;

const resolveLog = (file: string, root: string) =>
	file.startsWith("~/")
		? path.join(os.homedir(), file.slice(2))
		: path.resolve(root, file);

function readShadowLogs(cuts: Cut[], root: string) {
	const shas = new Map<string, string[]>();
	const untraced = new Map<string, string>();
	const unread = new Set<string>();
	const unlogged: string[] = [];
	for (const cut of cuts) {
		const file = resolveLog(cut.shadowLog, root);
		const dir = path.dirname(file);
		const text = readText(file);
		const log = text.state === "read" ? parseJsonl(text.data) : null;
		if (text.state === "unreadable") {
			untraced.set(cut.id, `${file}: ${text.message}`);
			unread.add(cut.id);
		} else if (log !== null && log.bad.length > 0) {
			untraced.set(cut.id, `${file} lines ${log.bad.join(", ")} are not JSON`);
			unread.add(cut.id);
		} else if (log === null && fs.existsSync(dir))
			unlogged.push(`${cut.id}: no commit logged yet at ${file}`);
		else if (log === null)
			untraced.set(
				cut.id,
				`state directory ${dir} is not on this machine, so its commits are untraced here`,
			);
		shas.set(cut.id, shasOfLog(log?.rows ?? []));
	}
	return { shas, untraced, unread, unlogged };
}

function readCuts(root: string): Cut[] {
	const read = readJson(path.join(root, CUTS));
	if (read.state !== "absent") return parseCuts(dataOrThrow(read));
	writeFd(2, `${CUTS}: absent, read as no cuts\n`);
	return [];
}

function readCutsInForce(root: string, source: PluginRepo, cuts: Cut[]): Cut[] {
	if (source.repo === CORE_REPO) return cuts;
	const pinnedMs = readPinnedReleaseTime(root, source.root);
	if (pinnedMs === null)
		writeFd(
			2,
			`${source.repo}: its pinned release is unread, so no cut is named for it\n`,
		);
	const pinned = pinnedMs ?? 0;
	return cuts.flatMap((c) => {
		if (Date.parse(c.cutAt) > pinned) return [];
		const isBackThere =
			c.restoredAt !== null && Date.parse(c.restoredAt) <= pinned;
		return isBackThere ? [] : [{ ...c, restoredAt: null }];
	});
}

function readRepo(
	source: PluginRepo,
	{
		root,
		nowMs,
		past,
		cuts,
	}: { root: string; nowMs: number; past: Row[]; cuts: Cut[] },
) {
	const { repo, tracker } = source;
	const longWindow = windowOf(nowMs, LONG_RUN_DAYS);
	const window = windowOf(nowMs, WINDOW_DAYS);
	const isInWindow = (i: ClosedIssue) => i.closedAt >= window.start;
	const recent = readOwnClosed(tracker, window);
	const isPooled = repo !== CORE_REPO && recent.length < POOL_UNDER;
	const span = isPooled ? longWindow : window;
	const issues = withCauseComments(
		tracker,
		span,
		isPooled ? readOwnClosed(tracker, span) : recent,
	);
	return {
		inForce: readCutsInForce(root, source, cuts),
		repo,
		isPooled,
		window: span,
		closed: issues.length,
		candidates: filterCandidates(issues),
		carried: carriedVerdicts(past, repo),
		issues,
		isInWindow,
	};
}
type RepoRead = ReturnType<typeof readRepo>;

function readGiven(file: string, repos: string[]) {
	const read = objectOrThrow(dataOrThrow(readJson(file)), file);
	const stray = Object.keys(read).find((repo) => !repos.includes(repo));
	if (stray !== undefined)
		throw new Error(`${file}: ${stray} is no repo this run reads`);
	return Object.fromEntries(
		Object.entries(read).map(([repo, v]) => [
			repo,
			parseVerdicts(v, `${file}: ${repo}`),
		]),
	);
}

function readInputs(root: string, nowMs: number, classified?: string) {
	const cuts = readCuts(root);
	const limits = newestLimits(
		parseRecord(readJsonl(path.join(root, RECORD))?.rows),
	);
	const dataset = path.join(root, DATASET);
	const past = parseRows(readJsonl(dataset)?.rows, dataset);
	const date = new Date(nowMs).toISOString().slice(0, 10);
	const recorded = new Set(
		past.filter((r) => r.date === date).map((r) => r.repo),
	);
	const due = readPluginRepos(root).filter((r) => !recorded.has(r.repo));
	const given =
		classified === undefined
			? null
			: readGiven(
					classified,
					due.map((r) => r.repo),
				);
	return {
		cuts,
		limits,
		past,
		recorded,
		given,
		repos: due.map((r) => readRepo(r, { root, nowMs, past, cuts })),
	};
}

type Inputs = ReturnType<typeof readInputs>;

function buildRepoRow(
	read: RepoRead,
	verdicts: Record<string, Verdict>,
	{ limits, past }: Inputs,
	run: { nowMs: number; shadow: ReturnType<typeof readShadowLogs> },
): Row {
	const isEscape = (n: number) => verdicts[String(n)]?.escape === true;
	const issues = read.issues.filter(read.isInWindow);
	const numbers = new Set(issues.map((i) => i.number));
	const candidates = read.candidates.filter((c) => numbers.has(c.number));
	const countEscapes = (found: { number: number }[]) =>
		found.filter((c) => isEscape(c.number)).length;
	const first = firstReading(past, read.repo) ?? {
		closed: issues.length,
		escapes: countEscapes(candidates),
	};
	return buildRow({
		repo: read.repo,
		standing: read.isPooled ? "pooled" : "own",
		bugs: countBugs(issues),
		longRun: read.isPooled
			? { closed: read.closed, escapes: countEscapes(read.candidates) }
			: null,
		nowMs: run.nowMs,
		window: windowOf(run.nowMs, WINDOW_DAYS),
		closedAts: issues.map((i) => i.closedAt),
		candidates,
		verdicts,
		cuts: read.inForce,
		shadow: run.shadow.shas,
		untraced: run.shadow.untraced,
		limits: {
			baseline: read.repo === CORE_REPO ? limits.baseline : rateOf(first), // ruling:R8637-1
			budget: limits.budget,
		},
	});
}

function reportShadow({
	unlogged,
	untraced,
	unread,
}: ReturnType<typeof readShadowLogs>) {
	for (const line of unlogged) writeFd(2, `shadow log absent: ${line}\n`);
	for (const [id, why] of untraced)
		writeFd(
			2,
			`shadow log ${unread.has(id) ? "unread" : "absent"}: ${id}: ${why}\n`,
		);
}

function record(
	inputs: Inputs,
	given: Record<string, Record<string, Verdict>>,
	run: { root: string; nowMs: number; json: boolean; write: boolean },
): 0 | 1 | 2 {
	const { cuts, repos, past, recorded, limits } = inputs;
	const merged = repos.map((read) => ({
		read,
		...mergeVerdicts(read.candidates, read.carried, given[read.repo] ?? {}),
	}));
	const faults = merged.flatMap((m) =>
		m.faults.map((f) => `- ${m.read.repo} ${f}`),
	);
	if (faults.length > 0) {
		writeFd(
			2,
			`measure-lapse-check: classify every candidate, and only those:\n${faults.join("\n")}\n`,
		);
		return 2;
	}
	const shadow = readShadowLogs(cuts, run.root);
	reportShadow(shadow);
	const own = merged.map(({ read, verdicts }) =>
		buildRepoRow(read, verdicts, inputs, { nowMs: run.nowMs, shadow }),
	);
	const pooled = repos.filter((r) => r.isPooled);
	const pool = recorded.has(POOL)
		? null
		: buildPoolRow(
				own.filter((row) => row.standing === "pooled"),
				past,
				{
					cuts: cuts.filter((c) => pooled.some((r) => r.inForce.includes(c))),
					budget: limits.budget,
				},
			);
	const rows = [...own, ...(pool === null ? [] : [pool])];
	if (run.write)
		fs.appendFileSync(
			path.join(run.root, DATASET),
			rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
		);
	writeFd(
		1,
		run.json
			? `${JSON.stringify(rows, null, 2)}\n`
			: rows.map(buildRowText).join("\n"),
	);
	return shadow.unread.size === 0 ? 0 : 1;
}

function list({ repos }: Inputs, json: boolean): number {
	const report = repos.map(({ repo, window, closed, candidates, carried }) => ({
		repo,
		window,
		closed,
		candidates,
		carried,
	}));
	writeFd(
		1,
		json
			? `${JSON.stringify(report, null, 2)}\n`
			: report.map(buildCandidatesText).join("\n"),
	);
	return 0;
}

function main(): number {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--now": "value",
			"--classified": "value",
			"--write": "boolean",
			"--json": "boolean",
			"--root": "value",
		},
	});
	const root = path.resolve(flagValue(flags, "--root") ?? worktreeRoot());
	const classified = flagValue(flags, "--classified");
	const write = "--write" in flags;
	if (write && classified === undefined)
		exitWith(usageRefusal(USAGE, "--write needs --classified"));
	const now = flagValue(flags, "--now");
	const nowMs = now === undefined ? clockNow() : parseInstant(now);
	if (nowMs === null)
		return exitWith(usageRefusal(USAGE, "--now is not a date"));
	let inputs: Inputs;
	try {
		inputs = readInputs(root, nowMs, classified);
	} catch (e) {
		writeFd(2, `measure-lapse-check: inputs unread: ${caught(e).message}\n`);
		return 3;
	}
	for (const repo of inputs.recorded)
		writeFd(2, `${repo}: already has a row for that date, so it is left out\n`);
	const json = "--json" in flags;
	return inputs.given === null
		? list(inputs, json)
		: record(inputs, inputs.given, { root, nowMs, json, write });
}

if (import.meta.main) process.exitCode = main();
