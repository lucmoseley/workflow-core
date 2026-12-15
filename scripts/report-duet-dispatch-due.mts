#!/usr/bin/env node

import path from "node:path";
import { logError } from "./lib/arbiter-core.js";
import { errMessage, now } from "./lib/check.js";
import {
	CREDIT_MAP,
	decideDueIssue,
	EVERY_MS,
	EVERY_TEXT,
	type MapComment,
	TITLE,
} from "./lib/duet-dispatch-due.mts";
import { gh, ghApiSlurp } from "./lib/gh.js";
import { gitCommonDirOrThrow } from "./lib/git.js";
import { hostRoot } from "./lib/host-root.js";
import { objectsOrThrow } from "./lib/json-shape.mts";
import { buildSkipLine, periodicReading } from "./lib/periodic-reading.js";
import { isCoreHost } from "./lib/plugin-state.js";
import { docCitation } from "./lib/script-path.js";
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

function closeOpen(reason: string): string {
	const open = openTrackingIssue({ title: TITLE }, { cwd: hostRoot() });
	if (!open) return `${reason}: nothing filed.`;
	gh(["issue", "close", String(open.number), "--comment", `${reason}.`]);
	return `${reason}: closed #${open.number}.`;
}

function settleDueIssue(nowMs: number): string {
	const action = decideDueIssue(
		nowMs,
		docCitation("agents/duet-dispatch.md"),
		readMapComments,
	);
	if (action.kind === "close") return closeOpen(action.reason);
	const filed = fileOrRefresh({
		title: TITLE,
		labels: [takesLabel("implement")],
		body: action.body,
	}).text;
	return `No Duet run on #${CREDIT_MAP} for ${action.today}. ${filed}`;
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
			() => settleDueIssue(nowMs),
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
