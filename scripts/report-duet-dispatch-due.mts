#!/usr/bin/env node

import path from "node:path";
import { logError } from "./lib/arbiter-core.js";
import { errMessage, now } from "./lib/check.js";
import {
	CREDIT_MAP,
	EVERY_MS,
	EVERY_TEXT,
	judgeDuetDay,
	type MapComment,
	TITLE,
} from "./lib/duet-dispatch-due.mts";
import { gh, ghApiSlurp } from "./lib/gh.js";
import { gitCommonDirOrThrow } from "./lib/git.js";
import { hostRoot } from "./lib/host-root.js";
import { objectsOrThrow } from "./lib/json-shape.mts";
import { buildSkipLine, periodicReading } from "./lib/periodic-reading.js";
import { isCoreHost } from "./lib/plugin-state.js";
import { buildStandaloneLine } from "./lib/standalone-line.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh, openTrackingIssue } from "./lib/tracking-issue.js";
import { writeFd } from "./lib/write-fd.js";

const WHERE = "report-duet-dispatch-due";

function readMapComments(): MapComment[] {
	return objectsOrThrow(
		ghApiSlurp(
			[
				`repos/{owner}/{repo}/issues/${CREDIT_MAP}/comments`,
				"-X",
				"GET",
				"-f",
				"per_page=100",
			],
			{ cwd: hostRoot() },
		),
		`#${CREDIT_MAP}'s comments`,
		{ body: "string", created_at: "string" },
	).map((c) => ({ body: c.body, createdAt: c.created_at }));
}

function buildBody(today: string): string {
	return [
		"Filed automatically by `scripts/report-duet-dispatch-due.mts`. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`## No Duet dispatch is recorded on the Duet credit map (#${CREDIT_MAP}) for ${today} (Pacific)`,
		"",
		"## What to do",
		"",
		"Run the procedure in `docs/agents/duet-dispatch.md`. This issue closes once step 7 records the run on the Duet credit map (#7869).",
		"",
		buildStandaloneLine("the Duet credit's daily dispatch (#7891)."),
	].join("\n");
}

function closeOpen(why: string): string {
	const open = openTrackingIssue({ title: TITLE }, { cwd: hostRoot() });
	if (!open) return `${why}: nothing filed.`;
	gh(["issue", "close", String(open.number), "--comment", `${why}.`]);
	return `${why}: closed #${open.number}.`;
}

function fileRun(nowMs: number): string {
	const verdict = judgeDuetDay(nowMs, readMapComments);
	if (verdict.kind === "ended")
		return closeOpen("The Duet credit ended on 8 Jan 2027 11:59 PM PST");
	if (verdict.kind === "run")
		return closeOpen(
			`A Duet run is recorded on #${CREDIT_MAP} for ${verdict.today}`,
		);
	const filed = fileOrRefresh({
		title: TITLE,
		labels: [takesLabel("implement")],
		body: buildBody(verdict.today),
	}).text;
	return `No Duet run on #${CREDIT_MAP} for ${verdict.today}. ${filed}`;
}

function main(): void {
	if (!isCoreHost(hostRoot())) {
		writeFd(1, "Not workflow-core itself: no Duet dispatch to file.\n");
		return;
	}
	try {
		const nowMs = now();
		const dir = gitCommonDirOrThrow(hostRoot());
		const gate = periodicReading(
			{
				stamp: path.join(dir, ".duet-dispatch-read"),
				lock: path.join(dir, ".duet-dispatch-read.lock"),
				script: path.basename(import.meta.filename),
				nowMs,
				everyMs: EVERY_MS,
			},
			() => fileRun(nowMs),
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
