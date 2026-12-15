#!/usr/bin/env node

import {
	CREDIT_MAP,
	decideDueIssue,
	EVERY_MS,
	EVERY_TEXT,
	TITLE,
} from "./lib/duet-dispatch-due.mts";
import { gh, ghApiSlurp } from "./lib/gh.js";
import { hostRoot } from "./lib/host-root.js";
import { objectsOrThrow } from "./lib/json-shape.mts";
import { runPeriodicReading } from "./lib/periodic-reading.js";
import { isCoreHost } from "./lib/plugin-state.js";
import { docCitation } from "./lib/script-path.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh, openTrackingIssue } from "./lib/tracking-issue.js";
import { writeFd } from "./lib/write-fd.js";

function readMapComments(): string[] {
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
		{ body: "string" },
	).map((c) => c.body);
}

function closeOpen(reason: string): string {
	const open = openTrackingIssue({ title: TITLE }, { cwd: hostRoot() });
	if (!open) return `${reason}: nothing filed.`;
	gh(["issue", "close", String(open.number), "--comment", `${reason}.`], {
		cwd: hostRoot(),
	});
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
	return `${action.reason}. ${filed}`;
}

function main(): void {
	if (!isCoreHost(hostRoot())) {
		writeFd(1, "Not workflow-core itself: no Duet dispatch to file.\n");
		return;
	}
	runPeriodicReading({
		script: import.meta.filename,
		stamp: ".duet-dispatch-read",
		read: settleDueIssue,
		everyMs: EVERY_MS,
		everyText: EVERY_TEXT,
	});
}

if (import.meta.main) main();
