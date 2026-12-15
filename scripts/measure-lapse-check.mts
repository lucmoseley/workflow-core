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
import { dataOrThrow, readJson, readText } from "./lib/file-read.js";
import { gh, ghJson, SEARCH_CAP } from "./lib/gh.js";
import { hostRoot } from "./lib/host-root.js";
import { parseJsonl, readJsonl } from "./lib/jsonl.js";
import {
	buildCandidatesText,
	buildRow,
	buildRowText,
	type ClosedIssue,
	CUTS,
	type Cut,
	DATASET,
	filterCandidates,
	mergeVerdicts,
	newestRow,
	parseClosed,
	parseCuts,
	parseVerdicts,
	shasOfLog,
	type Verdict,
	WINDOW_DAYS,
	type Window,
	windowOf,
} from "./lib/lapse-check.mts";
import { entryAt, lastEntry } from "./lib/list-entry.mts";
import { newestLimits, parseRecord, RECORD } from "./lib/machinery-rescore.mts";
import { scriptPath } from "./lib/script-path.js";
import { parseInstant } from "./lib/window-arg.mts";
import { requireKey } from "./lib/workflow-core-config.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("measure-lapse-check.mts")} [--now <iso>] [--classified <file> [--write]] [--json] [--root <dir>]
  --now         the reading instant (default: WFC_NOW, else the clock); the window is the ${WINDOW_DAYS} whole UTC days before it
  --classified  {"<n>": {"escape": true|false, "founderReaching": bool, "outsideVisible": bool}} for each candidate the last weekly row did not classify (it may re-classify one): print the rate and readings
  --write       with --classified, append the weekly row to ${DATASET}
  --json        the candidates, or the row, as JSON
  --root        the repo whose tracker, ${CUTS}, ${RECORD} and dataset are read (default: this host)
Exit: 0 read, a shadow log not yet written counted as no commits logged, and one whose state directory is not on this machine read as untraced; 1 a present shadow log unread, its escapes untraced; 2 refused; 3 the tracker, ${CUTS}, ${RECORD}, the dataset or the verdicts unread, nothing measured`;

const FIELDS = "number,title,body,closedAt";

function listClosed(
	tracker: string,
	search: string,
	fields: string,
): ClosedIssue[] {
	const rows = parseClosed(
		ghJson(
			[
				"issue",
				"list",
				"--repo",
				tracker,
				"--state",
				"closed",
				"--search",
				search,
				"--limit",
				String(SEARCH_CAP),
				"--json",
				fields,
			],
			{},
			gh,
		),
		`gh issue list --search ${search}`,
	);
	if (rows.length >= SEARCH_CAP)
		throw new Error(
			`${search}: ${SEARCH_CAP} results, search's cap: some unread`,
		);
	return rows;
}

function readClosed(tracker: string, window: Window) {
	const byNumber = new Map(
		window.days
			.flatMap((day) => listClosed(tracker, `closed:${day}`, FIELDS))
			.map((i) => [i.number, i]),
	);
	const first = entryAt(window.days, 0, "window day");
	const last = lastEntry(window.days, "window day");
	for (const i of listClosed(
		tracker,
		`"Caused by" in:comments closed:${first}..${last}`,
		`${FIELDS},comments`,
	))
		if (byNumber.has(i.number)) byNumber.set(i.number, i);
	return [...byNumber.values()];
}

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

function readInputs(root: string, nowMs: number, classified?: string) {
	const window = windowOf(nowMs);
	const cuts = parseCuts(dataOrThrow(readJson(path.join(root, CUTS))));
	const limits = newestLimits(
		parseRecord(readJsonl(path.join(root, RECORD))?.rows),
	);
	const given =
		classified === undefined
			? null
			: parseVerdicts(dataOrThrow(readJson(classified)), classified);
	const dataset = path.join(root, DATASET);
	const carried = newestRow(readJsonl(dataset)?.rows, dataset)?.verdicts ?? {};
	const issues = readClosed(requireKey("tracker", { root }), window);
	return { window, cuts, limits, given, carried, issues };
}

type Inputs = ReturnType<typeof readInputs>;

function record(
	{ window, cuts, limits, carried, issues }: Inputs,
	given: Record<string, Verdict>,
	run: { root: string; nowMs: number; json: boolean; write: boolean },
): 0 | 1 | 2 {
	const candidates = filterCandidates(issues);
	const { verdicts, faults } = mergeVerdicts(candidates, carried, given);
	if (faults.length > 0) {
		writeFd(
			2,
			`measure-lapse-check: classify every candidate, and only those:\n${faults.map((f) => `- ${f}`).join("\n")}\n`,
		);
		return 2;
	}
	const { shas, untraced, unread, unlogged } = readShadowLogs(cuts, run.root);
	for (const line of unlogged) writeFd(2, `shadow log absent: ${line}\n`);
	for (const [id, why] of untraced)
		writeFd(
			2,
			`shadow log ${unread.has(id) ? "unread" : "absent"}: ${id}: ${why}\n`,
		);
	const row = buildRow({
		nowMs: run.nowMs,
		window,
		closedAts: issues.map((i) => i.closedAt),
		candidates,
		verdicts,
		cuts,
		shadow: shas,
		untraced,
		limits,
	});
	if (run.write)
		fs.appendFileSync(path.join(run.root, DATASET), `${JSON.stringify(row)}\n`);
	writeFd(
		1,
		run.json ? `${JSON.stringify(row, null, 2)}\n` : buildRowText(row),
	);
	return unread.size === 0 ? 0 : 1;
}

function list({ window, carried, issues }: Inputs, json: boolean): number {
	const report = {
		window,
		closed: issues.length,
		candidates: filterCandidates(issues),
		carried,
	};
	writeFd(
		1,
		json ? `${JSON.stringify(report, null, 2)}\n` : buildCandidatesText(report),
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
	const root = path.resolve(flagValue(flags, "--root") ?? hostRoot());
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
	const json = "--json" in flags;
	return inputs.given === null
		? list(inputs, json)
		: record(inputs, inputs.given, { root, nowMs, json, write });
}

if (import.meta.main) process.exitCode = main();
