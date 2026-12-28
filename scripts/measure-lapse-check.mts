#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { stateDirFor } from "./lib/arbiter-core.js";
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
import {
	type Draw,
	drawSample,
	judgeDraws,
	type LoggedCommit,
	type Population,
	parseLoggedCommits,
	parseReadsByCut,
	READS_PER_RUN,
	type Reads,
	type Stratum,
} from "./lib/cut-sample.mts";
import { dataOrThrow, readJson, readText } from "./lib/file-read.js";
import { hostRoot, worktreeRoot } from "./lib/host-root.js";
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
	LONG_RUN_DAYS,
	mergeVerdicts,
	POOL,
	POOL_UNDER,
	parseCuts,
	parseRows,
	parseVerdicts,
	type Row,
	strataSince,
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

const USAGE = `usage: node ${scriptPath("measure-lapse-check.mts")} [--now <iso>] [--classified <file> [--sampled <file>] [--write]] [--json] [--root <dir>]
  Reads workflow-core and each repo that runs it on this machine; a repo that closed under ${POOL_UNDER} tickets is judged in the pool, its candidates listed over ${LONG_RUN_DAYS} days. Lists ${READS_PER_RUN} commits drawn from those each cut's shadow log gained since its last draw, across every repo.
  --now         the reading instant (default: WFC_NOW, else the clock); the window is the ${WINDOW_DAYS} whole UTC days before it
  --classified  {"<repo>": {"<n>": {"escape": true|false, "founderReaching": bool, "outsideVisible": bool}}} for each candidate no earlier row of that repo classified (it may re-classify one): print the rates and readings
  --sampled     {"<repo>": {"<cut>": {"<sha>": {"fault": true|false, "outsideVisible": bool, "why": "…"}}}} for each skipped commit listed, with the --now that listed it; a fault needs its why
  --write       with --classified, append a row per repo, and the pool's, to ${DATASET}; a repo with a row for that date is left out
  --json        the candidates, or the rows, as JSON
  --root        the workflow-core checkout whose ${CUTS}, ${RECORD} and dataset are read, and the rows written (default: the checkout it runs in)
Exit: 0 read (an absent ${CUTS} counts as no cuts and a shadow log not yet written as no commits; a workflow-core state directory on another machine reads as untraced); 1 a present shadow log unread; 2 refused; 3 a tracker, ${CUTS}, ${RECORD}, the dataset or the verdicts unread, nothing measured`;

interface ShadowLogs {
	commits: Map<string, LoggedCommit[]>;
	untraced: Map<string, string>;
	unread: Set<string>;
	unlogged: string[];
}

function readLog(file: string): LoggedCommit[] | null {
	const text = dataOrThrow(readText(file));
	if (text === null) return null;
	const log = parseJsonl(text);
	if (log.bad.length > 0)
		throw new Error(`lines ${log.bad.join(", ")} are not JSON`);
	return parseLoggedCommits(log.rows);
}

function readShadowLogs(cuts: Cut[], repoRoot: string): ShadowLogs {
	const dir = stateDirFor(hostRoot(repoRoot, { env: {} })); // ruling:R8647-2
	const read: ShadowLogs = {
		commits: new Map(),
		untraced: new Map(),
		unread: new Set(),
		unlogged: [],
	};
	const isHere = fs.existsSync(dir);
	for (const { id, shadowLog } of cuts) {
		const file = path.join(dir, shadowLog);
		try {
			const commits = readLog(file);
			if (commits !== null) read.commits.set(id, commits);
			else if (isHere)
				read.unlogged.push(`${id}: no commit logged yet at ${file}`);
			else
				read.untraced.set(
					id,
					`state directory ${dir} is not on this machine, so its commits are untraced here`,
				);
		} catch (e) {
			read.untraced.set(id, `${file}: ${caught(e).message}`);
			read.unread.add(id);
		}
	}
	return read;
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
	const shadow = readShadowLogs(cuts, source.root);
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
		root: source.root,
		shadow,
		isPooled,
		closedInWindow: recent.length,
		window: span,
		closed: issues.length,
		candidates: filterCandidates(issues),
		carried: carriedVerdicts(past, repo),
		issues,
		isInWindow,
	};
}
type RepoRead = ReturnType<typeof readRepo>;

function drawFrom(
	repos: RepoRead[],
	past: Row[],
	nowMs: number,
): Map<string, Draw[]> {
	const window = windowOf(nowMs, WINDOW_DAYS);
	const pooledClosed = repos
		.filter((r) => r.isPooled)
		.reduce((a, r) => a + r.closedInWindow, 0);
	const populations = repos.flatMap((r) =>
		[...r.shadow.commits].flatMap(([cut, commits]): Population[] => {
			const start =
				strataSince(past, r.repo, window.start)
					.filter((s) => s.cut === cut)
					.map((s) => s.end)
					.sort()
					.at(-1) ?? window.start;
			if (start >= window.end) return [];
			const from = Date.parse(start);
			const to = Date.parse(window.end);
			return [
				{
					repo: r.repo,
					cut,
					start,
					end: window.end,
					commits: commits.filter((c) => c.atMs >= from && c.atMs < to),
					judgedOver: r.isPooled ? pooledClosed : r.closedInWindow,
				},
			];
		}),
	);
	const draws = drawSample(populations, READS_PER_RUN);
	return new Map(
		repos.map((r) => [r.repo, draws.filter((d) => d.repo === r.repo)]),
	);
}

function readGiven<T>(
	file: string,
	repos: string[],
	parse: (v: unknown, what: string) => T,
): Record<string, T> {
	const read = objectOrThrow(dataOrThrow(readJson(file)), file);
	const stray = Object.keys(read).find((repo) => !repos.includes(repo));
	if (stray !== undefined)
		throw new Error(`${file}: ${stray} is no repo this run reads`);
	return Object.fromEntries(
		Object.entries(read).map(([repo, v]) => [
			repo,
			parse(v, `${file}: ${repo}`),
		]),
	);
}

function readInputs(
	root: string,
	nowMs: number,
	{ classified, sampled }: { classified?: string; sampled?: string },
) {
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
	const names = due.map((r) => r.repo);
	const given =
		classified === undefined
			? null
			: {
					verdicts: readGiven(classified, names, parseVerdicts),
					reads:
						sampled === undefined
							? {}
							: readGiven(sampled, names, parseReadsByCut),
				};
	const repos = due.map((r) => readRepo(r, { root, nowMs, past, cuts }));
	return {
		cuts,
		limits,
		past,
		recorded,
		given,
		repos,
		draws: drawFrom(repos, past, nowMs),
	};
}

type Inputs = ReturnType<typeof readInputs>;

function buildRepoRow(
	read: RepoRead,
	{
		verdicts,
		strata,
	}: { verdicts: Record<string, Verdict>; strata: Stratum[] },
	{ limits, past }: Inputs,
	nowMs: number,
): Row {
	const isEscape = (n: number) => verdicts[String(n)]?.escape === true;
	const issues = read.issues.filter(read.isInWindow);
	const numbers = new Set(issues.map((i) => i.number));
	const candidates = read.candidates.filter((c) => numbers.has(c.number));
	const countEscapes = (found: { number: number }[]) =>
		found.filter((c) => isEscape(c.number)).length;
	const window = windowOf(nowMs, WINDOW_DAYS);
	return buildRow({
		repo: read.repo,
		standing: read.isPooled ? "pooled" : "own",
		bugs: countBugs(issues),
		longRun: read.isPooled
			? { closed: read.closed, escapes: countEscapes(read.candidates) }
			: null,
		nowMs,
		window,
		closedAts: issues.map((i) => i.closedAt),
		candidates,
		verdicts,
		cuts: read.inForce,
		shadow: new Map(
			[...read.shadow.commits].map(([id, commits]) => [
				id,
				commits.map((c) => c.sha),
			]),
		),
		untraced: read.shadow.untraced,
		budget: limits.budget,
		strata,
		pastStrata: strataSince(past, read.repo, window.start),
	});
}

function reportShadow(repos: RepoRead[]): 0 | 1 {
	for (const { repo, shadow } of repos) {
		if (repo === CORE_REPO)
			for (const line of shadow.unlogged)
				writeFd(2, `shadow log absent: ${line}\n`);
		for (const [id, why] of shadow.untraced)
			if (shadow.unread.has(id))
				writeFd(2, `shadow log unread: ${repo}: ${id}: ${why}\n`);
			else if (repo === CORE_REPO)
				writeFd(2, `shadow log absent: ${id}: ${why}\n`);
	}
	return repos.some((r) => r.shadow.unread.size > 0) ? 1 : 0;
}

function record(
	inputs: Inputs,
	given: NonNullable<Inputs["given"]>,
	run: { root: string; nowMs: number; json: boolean; write: boolean },
): 0 | 1 | 2 {
	const { cuts, repos, past, recorded, limits, draws } = inputs;
	const merged = repos.map((read) => {
		const listed = mergeVerdicts(
			read.candidates,
			read.carried,
			given.verdicts[read.repo] ?? {},
		);
		const reads: Record<string, Reads> = given.reads[read.repo] ?? {};
		const judged = judgeDraws(draws.get(read.repo) ?? [], reads);
		return {
			read,
			verdicts: listed.verdicts,
			strata: judged.strata,
			faults: [...listed.faults, ...judged.faults],
		};
	});
	const faults = merged.flatMap((m) =>
		m.faults.map((f) => `- ${m.read.repo} ${f}`),
	);
	if (faults.length > 0) {
		writeFd(
			2,
			`measure-lapse-check: classify every candidate and judge every commit drawn, and only those:\n${faults.join("\n")}\n`,
		);
		return 2;
	}
	const own = merged.map((m) => buildRepoRow(m.read, m, inputs, run.nowMs));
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
	return reportShadow(repos);
}

function list({ repos, draws }: Inputs, json: boolean): 0 | 1 {
	const report = repos.map(
		({ repo, root, window, closed, candidates, carried }) => ({
			repo,
			root,
			window,
			closed,
			candidates,
			carried,
			draws: draws.get(repo) ?? [],
		}),
	);
	writeFd(
		1,
		json
			? `${JSON.stringify(report, null, 2)}\n`
			: report.map(buildCandidatesText).join("\n"),
	);
	return reportShadow(repos);
}

function main(): number {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--now": "value",
			"--classified": "value",
			"--sampled": "value",
			"--write": "boolean",
			"--json": "boolean",
			"--root": "value",
		},
	});
	const root = path.resolve(flagValue(flags, "--root") ?? worktreeRoot());
	const classified = flagValue(flags, "--classified");
	const sampled = flagValue(flags, "--sampled");
	const write = "--write" in flags;
	if (write && classified === undefined)
		exitWith(usageRefusal(USAGE, "--write needs --classified"));
	if (sampled !== undefined && classified === undefined)
		exitWith(usageRefusal(USAGE, "--sampled needs --classified"));
	const now = flagValue(flags, "--now");
	const nowMs = now === undefined ? clockNow() : parseInstant(now);
	if (nowMs === null)
		return exitWith(usageRefusal(USAGE, "--now is not a date"));
	let inputs: Inputs;
	try {
		inputs = readInputs(root, nowMs, { classified, sampled });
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
