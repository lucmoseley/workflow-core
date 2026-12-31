#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { readBuildStart } from "./lib/build-launch.mts";
import { caught } from "./lib/caught.js";
import {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { isReviewer } from "./lib/dispatch-rules.js";
import { asObject } from "./lib/json-shape.mts";
import { listTranscripts, projectDirs } from "./lib/project-dirs.js";
import { scriptPath } from "./lib/script-path.js";
import { subagentDirOf } from "./lib/transcript.js";
import { isInWindow, parseWindow, type Window } from "./lib/window-arg.mts";
import { writeFd } from "./lib/write-fd.js";

// ruled, workflow-core#8624 Q1
const TARGET = 120;
const MODEL = "claude-sonnet-5-6";
const EFFORT = "medium";
// measured, workflow-core#8662: no launched Sonnet build before it
const DEFAULT_SINCE = "2026-12-29T01:00:00Z";

const USAGE = `usage: node ${scriptPath("count-sonnet-builds.mts")} [--since <time|date|Nd>] [--dir <path>]`;

function isReviewed(file: string): boolean {
	const dir = subagentDirOf(file);
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch (e) {
		if (caught(e).code === "ENOENT") return false;
		throw e;
	}
	return names
		.filter((name) => name.endsWith(".meta.json"))
		.some((name) => {
			const meta = asObject(
				JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")),
			);
			return isReviewer({ subagent_type: meta?.agentType });
		});
}

function countReviewed(
	files: string[],
	window: Window,
): { reviewed: number; unread: string[] } {
	const reviewed = new Set<string>();
	const unread: string[] = [];
	for (const file of files)
		try {
			const start = readBuildStart(file);
			if (
				start?.model === MODEL &&
				!start.compacted &&
				start.effort === EFFORT &&
				isInWindow(window, start.startedAt) &&
				isReviewed(file)
			)
				reviewed.add(start.messageId);
		} catch (e) {
			unread.push(`${file}: ${caught(e).message}`);
		}
	return { reviewed: reviewed.size, unread };
}

function main(argv: string[]): number {
	const { flags } = parseOrExit(argv, {
		usage: USAGE,
		flags: { "--dir": "value", "--since": "value" },
	});
	const window = parseWindow({
		since: flagValue(flags, "--since"),
		until: undefined,
		now: now(),
		defaultSince: DEFAULT_SINCE,
	});
	if (typeof window === "string") return exitWith(usageRefusal(USAGE, window));
	const dir = flagValue(flags, "--dir");
	const dirs = dir ? [dir] : projectDirs();
	const { found, absent, unreadable } = listTranscripts(dirs);
	for (const why of unreadable) writeFd(2, `not read: ${why}\n`);
	if (absent.length + unreadable.length === dirs.length) {
		writeFd(2, `no transcript directory read: ${dirs.join(", ")}\n`);
		return 2;
	}
	const { reviewed, unread } = countReviewed(found, window);
	for (const why of unread) writeFd(2, `not read: ${why}\n`);
	writeFd(1, `${reviewed} of ${TARGET}\n`);
	return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
