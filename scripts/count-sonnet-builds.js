#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { readBuildStart } = require("./lib/build-launch.js");
const { caught } = require("./lib/caught.js");
const {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} = require("./lib/cli-args.js");
const { now } = require("./lib/clock.js");
const { asObject } = require("./lib/json-shape.mts");
const { listTranscripts, projectDirs } = require("./lib/project-dirs.js");
const { scriptPath } = require("./lib/script-path.js");
const { subagentDirOf } = require("./lib/transcript.js");
const { isInWindow, parseWindow } = require("./lib/window-arg.mts");
const { writeFd } = require("./lib/write-fd.js");

// ruled, #8624 Q1
const TARGET = 120;
const MODEL = "claude-sonnet-5-6";
const EFFORT = "medium";
const DEFAULT_SINCE = "2026-12-29T01:00:00Z";
const REVIEWER = /^(?:[\w-]+:)?code-reviewer$/;

const USAGE = `usage: node ${scriptPath("count-sonnet-builds.js")} [--since <time|date|Nd>] [--dir <path>]`;

/** @param {string} file */
function isReviewed(file) {
	const dir = subagentDirOf(file);
	let names;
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
			return REVIEWER.test(String(meta?.agentType));
		});
}

/**
 * @param {string[]} files
 * @param {import("./lib/window-arg.mts").Window} window
 * @returns {{reviewed: number, unread: string[]}}
 */
function countReviewed(files, window) {
	/** @type {Set<string>} */
	const reviewed = new Set();
	/** @type {string[]} */
	const unread = [];
	for (const file of files)
		try {
			const start = readBuildStart(file);
			if (
				start?.model === MODEL &&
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

/** @param {string[]} argv */
function main(argv) {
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

process.exitCode = main(process.argv.slice(2));
