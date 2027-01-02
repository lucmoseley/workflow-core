#!/usr/bin/env node

import path from "node:path";
import { hostRoot } from "./lib/host-root.js";
import { readWholeJsonlRows } from "./lib/jsonl.js";
import {
	DUE_TITLE,
	judgeDue,
	parseRecord,
	RECORD,
} from "./lib/machinery-rescore.mts";
import { malformedAnswerError } from "./lib/outcome-error.js";
import { runDailyReading } from "./lib/periodic-reading.js";
import { isCoreHost } from "./lib/plugin-state.js";
import { buildStandaloneLine } from "./lib/standalone-line.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh, findTrackingIssue } from "./lib/tracking-issue.js";
import { writeFd } from "./lib/write-fd.js";

function readSeedDate(): string {
	const file = path.join(hostRoot(), RECORD);
	const seed = parseRecord(readWholeJsonlRows(file)).find(
		(r) => r.mode === "seed",
	);
	if (seed === undefined)
		throw malformedAnswerError(`${RECORD} holds no seed row`);
	return seed.date;
}

const buildBody = (why: string) =>
	[
		"Filed automatically by `scripts/report-machinery-rescore-due.mts`, which reads this repo once a day at session start and rewrites this body at each reading while this issue is open. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		"## The quarterly machinery re-score is due",
		"",
		`${why}.`,
		"",
		"## What to do",
		"",
		"From workflow-core's own checkout, run the `machinery-rescore` skill on this issue.",
		"",
		buildStandaloneLine("the quarterly machinery re-score (workflow-core#8065)."),
	].join("\n");

function fileRun(nowMs: number): string {
	const opts = { cwd: hostRoot() };
	const verdict = judgeDue(
		(state) => findTrackingIssue({ title: DUE_TITLE }, state, opts),
		readSeedDate(),
		nowMs,
	);
	const figure = `Last re-score: ${verdict.last}; ${verdict.why}`;
	if (!verdict.due)
		return `${figure}; next due ${verdict.next}: nothing filed.`;
	return `${figure}. ${
		fileOrRefresh({
			title: DUE_TITLE,
			labels: [takesLabel("implement")],
			body: buildBody(figure),
		}).text
	}`;
}

function main(): void {
	if (!isCoreHost(hostRoot())) {
		writeFd(1, "Not workflow-core itself: no machinery re-score to file.\n");
		return;
	}
	runDailyReading({
		script: import.meta.filename,
		stamp: ".machinery-rescore-read",
		read: fileRun,
	});
}

if (import.meta.main) main();
