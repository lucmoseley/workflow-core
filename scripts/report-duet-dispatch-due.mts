#!/usr/bin/env node

import {
	eligibleTickets,
	isDuetGated,
	landingOf,
	type Ticket,
} from "./lib/duet-dispatch.mts";
import {
	type DueReads,
	decideDueIssue,
	EVERY_MS,
	EVERY_TEXT,
	TITLE,
} from "./lib/duet-dispatch-due.mts";
import {
	readMapComments,
	readOpenTickets,
	readRefState,
	readTree,
} from "./lib/duet-reads.mts";
import { gh } from "./lib/gh.js";
import { hostRoot } from "./lib/host-root.js";
import { runPeriodicReading } from "./lib/periodic-reading.js";
import { frontierTickets } from "./lib/pick-next-frontier.mts";
import { isCoreHost } from "./lib/plugin-state.js";
import { docCitation } from "./lib/script-path.js";
import { takesLabel } from "./lib/takes-label.js";
import { fileOrRefresh, openTrackingIssue } from "./lib/tracking-issue.js";
import { writeFd } from "./lib/write-fd.js";

function buildDueReads(): DueReads {
	const root = hostRoot();
	let tickets: Ticket[] | null = null;
	const open = (): Ticket[] => {
		tickets ??= readOpenTickets(root);
		return tickets;
	};
	return {
		comments: () => readMapComments(root),
		threads: () =>
			open()
				.filter((t) => isDuetGated(t.body))
				.map(({ number }) => {
					const ref = readRefState(root, number);
					if (!ref.ok) throw new Error(ref.why);
					return { ticket: number, landing: landingOf(ref.state) };
				}),
		eligible: (keptLocal) => {
			const tree = readTree(root);
			return eligibleTickets(open(), tree, keptLocal).length === 0
				? []
				: eligibleTickets(frontierTickets(root), tree, keptLocal);
		},
	};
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
		buildDueReads(),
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
