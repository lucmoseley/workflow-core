#!/usr/bin/env node

import { caught } from "./lib/caught.js";
import {
	flagValue,
	parseOrCode,
	printExit,
	usageRefusal,
} from "./lib/cli-args.js";
import {
	costReport,
	gateLines,
	pickReport,
	statusReport,
	THREADS_PER_ACCOUNT_DAY,
	type Ticket,
	threadMessage,
} from "./lib/duet-dispatch.mts";
import { runRecordsOf } from "./lib/duet-dispatch-due.mts";
import { readMapComments, readRefState, readTree } from "./lib/duet-reads.mts";
import { readTail } from "./lib/file-read.js";
import { ghJson } from "./lib/gh.js";
import { hostRoot } from "./lib/host-root.js";
import { asObject } from "./lib/json-shape.mts";
import { entryAt } from "./lib/list-entry.mts";
import { frontierTickets } from "./lib/pick-next-frontier.mts";
import { docPath, scriptPath } from "./lib/script-path.js";
import { sessionSpendUsd } from "./lib/session-spend.js";
import { writeFd } from "./lib/write-fd.js";

const ME = scriptPath("duet-dispatch.mts");
const USAGE = [
	`usage: node ${ME} pick [--limit <n>]`,
	`       node ${ME} message <ticket>…`,
	`       node ${ME} gate <ticket>`,
	`       node ${ME} status <ticket>…`,
	`       node ${ME} cost <transcript.jsonl>…`,
].join("\n");

function readTicket(n: number): Ticket {
	const v = asObject(
		ghJson(["issue", "view", String(n), "--json", "title,body"]),
	);
	if (v === null || typeof v.title !== "string" || typeof v.body !== "string")
		throw new Error(`gh issue view ${n} gave no title and body`);
	return { number: n, title: v.title, body: v.body };
}

function readCost(file: string): readonly [string, number] {
	if (readTail(file, 1).state !== "read")
		throw new Error(`no transcript at ${file}`);
	return [file, sessionSpendUsd(file)];
}

function main(argv = process.argv.slice(2)): number {
	const many = { usage: USAGE, min: 1, max: Number.POSITIVE_INFINITY };
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		commands: {
			pick: { usage: USAGE, flags: { "--limit": "value" }, min: 0, max: 0 },
			message: many,
			gate: { usage: USAGE, min: 1, max: 1 },
			status: many,
			cost: many,
		},
	});
	if (typeof parsed === "number") return parsed;
	const root = hostRoot();
	try {
		if (parsed.command === "pick") {
			const raw = flagValue(parsed.flags, "--limit");
			const limit = raw === undefined ? THREADS_PER_ACCOUNT_DAY : Number(raw);
			if (!Number.isInteger(limit) || limit < 1)
				return printExit(
					usageRefusal(USAGE, "--limit takes a whole number above 0"),
				);
			writeFd(
				1,
				pickReport(
					frontierTickets(root),
					readTree(root),
					limit,
					runRecordsOf(readMapComments(root)).keptLocal,
				),
			);
			return 0;
		}
		if (parsed.command === "cost") {
			writeFd(1, costReport(parsed.positionals.map(readCost)));
			return 0;
		}
		const bad = parsed.positionals.filter((p) => !/^\d+$/.test(p));
		if (bad.length > 0)
			return printExit(
				usageRefusal(USAGE, `not a ticket number: ${bad.join(", ")}`),
			);
		const tickets = parsed.positionals.map(Number);
		if (parsed.command === "message") {
			writeFd(
				1,
				`${threadMessage(
					tickets.map(readTicket),
					docPath("agents/duet-thread-brief.md"),
				)}\n`,
			);
			return 0;
		}
		if (parsed.command === "gate") {
			writeFd(1, `${gateLines(entryAt(tickets, 0, "ticket"), ME)}\n`);
			return 0;
		}
		const report = statusReport(
			tickets.map((n) => [n, readRefState(root, n)] as const),
		);
		writeFd(1, report.text);
		return report.code;
	} catch (e) {
		writeFd(2, `duet-dispatch: ${caught(e).message}\n`);
		return 1;
	}
}

if (import.meta.main) process.exitCode = main();
