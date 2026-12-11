#!/usr/bin/env node

import path from "node:path";
import { logError } from "./lib/arbiter-core.js";
import { errMessage, now } from "./lib/check.js";
import { parseOrExit } from "./lib/cli-args.js";
import { ghDefaultRepo, ghJson, SEARCH_CAP } from "./lib/gh.js";
import { hostRoot } from "./lib/host-root.js";
import { asObject, labelNames } from "./lib/json-shape.mts";
import { markersDir } from "./lib/marker-root.js";
import { buildSkipLine, periodicReading } from "./lib/periodic-reading.js";
import { isCoreHost } from "./lib/plugin-state.js";
import { qualifyProse } from "./lib/qualify-citations.js";
import { scriptPath } from "./lib/script-path.js";
import { takesLabel } from "./lib/takes-label.js";
import { repoRoot } from "./lib/test-pass-marker.js";
import {
	type Created,
	createdRange,
	EVERY_MS,
	EVERY_TEXT,
	type InflowPorts,
	inflowOutcome,
	TITLE,
} from "./lib/tracker-inflow.mts";
import { fileOrRefresh, findTrackingIssue } from "./lib/tracking-issue.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("report-tracker-inflow.mts")} [--dry-run]\n  --dry-run  read now, whatever the stamp says; print the reading and file nothing`;

const STAMP = ".tracker-inflow-read";
const LOCK = ".tracker-inflow-read.lock";
const WHERE = "report-tracker-inflow";

function count(q: string): number {
	const answer = asObject(
		ghJson([
			"api",
			"-X",
			"GET",
			"search/issues",
			"-f",
			`q=${q}`,
			"-f",
			"per_page=1",
		]),
	);
	if (answer?.incomplete_results === true)
		throw new Error(`the search for "${q}" came back incomplete`);
	if (typeof answer?.total_count !== "number")
		throw new Error(`the search for "${q}" gave no total_count`);
	return answer.total_count;
}

function buildPorts(): InflowPorts {
	const repo = ghDefaultRepo();
	return {
		repo,
		count,
		listCreated(from, to): Created[] {
			const rows = ghJson([
				"issue",
				"list",
				"--repo",
				repo,
				"--state",
				"all",
				"--search",
				createdRange(from, to),
				"--json",
				"title,labels",
				"--limit",
				String(SEARCH_CAP),
			]);
			if (!Array.isArray(rows)) throw new Error("gh issue list gave no list");
			return rows.map((row) => {
				const o = asObject(row);
				return {
					title: typeof o?.title === "string" ? o.title : "",
					labels: labelNames(o?.labels),
				};
			});
		},
		lastClosedAt() {
			const closedAt = findTrackingIssue({ title: TITLE }, "all")?.closedAt;
			return closedAt ? Date.parse(closedAt) : null;
		},
		fileOrRefresh: (body) =>
			fileOrRefresh({ title: TITLE, labels: [takesLabel("wayfinder")], body })
				.text,
	};
}

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--dry-run": "boolean" },
	});
	const dryRun = "--dry-run" in flags;
	try {
		const finish = isCoreHost(hostRoot()) ? undefined : qualifyProse;
		const nowMs = now();
		const outcome = () => inflowOutcome(buildPorts(), nowMs, dryRun, finish);
		if (dryRun) {
			writeFd(1, `${outcome()}\n`);
			return;
		}
		const canonical = repoRoot(hostRoot());
		if (!canonical) throw new Error("git names no canonical checkout");
		const dir = markersDir(canonical);
		const gate = periodicReading(
			{
				stamp: path.join(dir, STAMP),
				lock: path.join(dir, LOCK),
				script: path.basename(import.meta.filename),
				nowMs,
				everyMs: EVERY_MS,
			},
			outcome,
		);
		writeFd(1, `${gate.ran ? gate.value : buildSkipLine(gate, EVERY_TEXT)}\n`);
	} catch (e) {
		logError(WHERE, e);
		writeFd(
			2,
			`FAILED OPEN: ${errMessage(e)} — recorded in the guard-error log; the next reading, ${EVERY_TEXT} or more on, retries.\n`,
		);
	}
}

if (import.meta.main) main();
