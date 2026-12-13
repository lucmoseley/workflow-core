#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { caught } from "./lib/caught.js";
import { CHILD_TIMEOUT_MS, spawnOrThrow } from "./lib/child-spawn.js";
import {
	flagValue,
	parseOrCode,
	printExit,
	usageRefusal,
} from "./lib/cli-args.js";
import {
	droppedBranch,
	duetBranch,
	gateLines,
	implementTickets,
	isDroppedBranchOf,
	pickReport,
	type Reading,
	statusReport,
	THREADS_PER_ACCOUNT_DAY,
	type Ticket,
	threadMessage,
} from "./lib/duet-dispatch.mts";
import { readText } from "./lib/file-read.js";
import { ghJson } from "./lib/gh.js";
import { gitReader } from "./lib/git.js";
import { digestOf } from "./lib/guard-digest.js";
import { hostRoot } from "./lib/host-root.js";
import { asObject } from "./lib/json-shape.mts";
import { entryAt } from "./lib/list-entry.mts";
import { mainCheckout } from "./lib/main-checkout.js";
import { queueLogFile, readQueueRows } from "./lib/queue-log.js";
import { docPath, scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const ME = scriptPath("duet-dispatch.mts");
const USAGE = [
	`usage: node ${ME} pick [--limit <n>]`,
	`       node ${ME} message <ticket>…`,
	`       node ${ME} gate <ticket>`,
	`       node ${ME} status <ticket>…`,
].join("\n");

const ANCHORS_REL = ".claude/guard-registry-anchors.json";

function reachedSet(root: string): Set<string> {
	const read = readText(path.join(root, ANCHORS_REL));
	if (read.state !== "read") throw new Error(`${ANCHORS_REL} is unreadable`);
	const anchors = asObject(JSON.parse(read.data));
	if (anchors === null) throw new Error(`${ANCHORS_REL} is not an object`);
	const reached = new Set<string>();
	for (const guard of Object.keys(anchors))
		for (const rel of digestOf(root, guard).hashed) reached.add(rel);
	return reached;
}

function trackedFiles(root: string): Set<string> {
	const r = gitReader(root)(["ls-files", "-z"], []);
	if (!r.ok) throw new Error(`git ls-files failed: ${r.why}`);
	return new Set(r.out.split("\0").filter(Boolean));
}

function frontierTickets(root: string): Ticket[] {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duet-pick-"));
	try {
		const out = spawnOrThrow(
			process.env.WFC_NODE || process.execPath,
			[
				path.join(import.meta.dirname, "pick-next.js"),
				"--json",
				"--no-log",
				"--no-prewarm",
				"--dump-bodies",
				dir,
			],
			{ cwd: root, timeout: CHILD_TIMEOUT_MS },
		);
		return implementTickets(JSON.parse(out), (n) => {
			const body = readText(path.join(dir, `${n}.md`));
			if (body.state !== "read")
				throw new Error(`pick-next.js dumped no readable body for #${n}`);
			return body.data;
		});
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function readTicket(n: number): Ticket {
	const v = asObject(
		ghJson(["issue", "view", String(n), "--json", "title,body"]),
	);
	if (v === null || typeof v.title !== "string" || typeof v.body !== "string")
		throw new Error(`gh issue view ${n} gave no title and body`);
	return { number: n, title: v.title, body: v.body };
}

function refReading(root: string, n: number): Reading {
	const queued = `refs/heads/${duetBranch(n)}`;
	const r = gitReader(root)(
		["ls-remote", "origin", queued, `refs/heads/${droppedBranch(n)}*`],
		[],
	);
	if (!r.ok) return { ok: false, why: `git ls-remote origin failed: ${r.why}` };
	const heads = r.out
		.split("\n")
		.filter(Boolean)
		.map((l) => {
			const [sha = "", ref = ""] = l.split("\t");
			return { sha, branch: ref.replace(/^refs\/heads\//, "") };
		});
	const dropped = heads.find((h) => isDroppedBranchOf(n, h.branch, h.sha));
	const events = readQueueRows(queueLogFile(mainCheckout(root) ?? root)).filter(
		(row): row is typeof row & { event: "land" | "drop" } =>
			row.ref === queued && (row.event === "land" || row.event === "drop"),
	);
	const last = events.at(-1);
	return {
		ok: true,
		state: {
			queuedSha: heads.find((h) => h.branch === duetBranch(n))?.sha ?? null,
			dropped: dropped ?? null,
			lastEvent:
				last === undefined ? null : { event: last.event, sha: last.sha },
		},
	};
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
			const reached = reachedSet(root);
			const tracked = trackedFiles(root);
			const tree = {
				isFile: (rel: string) => tracked.has(rel),
				isReached: (rel: string) => reached.has(rel),
			};
			writeFd(1, pickReport(frontierTickets(root), tree, limit));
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
			tickets.map((n) => [n, refReading(root, n)] as const),
		);
		writeFd(1, report.text);
		return report.code;
	} catch (e) {
		writeFd(2, `duet-dispatch: ${caught(e).message}\n`);
		return 1;
	}
}

if (import.meta.main) process.exitCode = main();
