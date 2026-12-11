#!/usr/bin/env node

const fs = require("node:fs");
const { writeFd } = require("./lib/write-fd.js");
const path = require("node:path");

const {
	isHardCarveOut,
	isAdjacent,
	scanSession,
} = require("./lib/implement-carveout.js");
const {
	listTranscripts,
	oneCopyEach,
	projectDirs,
} = require("./lib/project-dirs.js");
const {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} = require("./lib/cli-args");
const { now } = require("./lib/clock.js");
const { isInWindow, parseWindow } = require("./lib/window-arg.mts");

const COMMAND = "implement";

const DEFAULT_SINCE = "2026-08-25T04:48:06Z";

const USAGE =
	"usage: node scripts/measure-implement-carveout.js [--since <time|date|Nd>] [--until <time|date|Nd>] [--dir <path>]";

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
	const { flags } = parseOrExit(argv, {
		usage: USAGE,
		flags: { "--dir": "value", "--since": "value", "--until": "value" },
	});
	const window = parseWindow({
		since: flagValue(flags, "--since"),
		until: flagValue(flags, "--until"),
		now: now(),
		defaultSince: DEFAULT_SINCE,
	});
	if (typeof window === "string") return exitWith(usageRefusal(USAGE, window));
	return { dir: flagValue(flags, "--dir"), window };
}

/**
 * @typedef {object} Tally
 * @property {number} total
 * @property {number} opusCount
 * @property {number} hard
 * @property {number} adjacentOnly
 * @property {number} plainMiss
 * @property {number} unreadableFiles
 * @property {number} capped
 * @property {number} unparseableStart
 * @property {{ file: string, paths: string[] }[]} misses
 */

/**
 * @param {Tally} t
 * @param {string} file
 * @param {ReturnType<typeof scanSession>} s
 */
function classifySession(t, file, s) {
	t.total += 1;
	if (s.model !== "opus") return;
	t.opusCount += 1;
	const h = isHardCarveOut(s.paths);
	if (h.hit) {
		t.hard += 1;
		return;
	}
	const a = isAdjacent(s.paths);
	if (a.hit) {
		t.adjacentOnly += 1;
		return;
	}
	t.plainMiss += 1;
	t.misses.push({ file: path.basename(file), paths: s.paths });
}

/**
 * @param {string[]} files
 * @param {import("./lib/window-arg.mts").Window} window
 * @returns {Tally}
 */
function tallySessions(files, window) {
	/** @type {Tally} */
	const t = {
		total: 0,
		opusCount: 0,
		hard: 0,
		adjacentOnly: 0,
		plainMiss: 0,
		unreadableFiles: 0,
		capped: 0,
		unparseableStart: 0,
		misses: [],
	};
	for (const file of files) {
		let text;
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			t.unreadableFiles += 1;
			continue;
		}
		const s = scanSession(text);
		if (s.capped) t.capped += 1;
		if (s.command !== COMMAND) continue;
		if (s.startedAt === null) {
			t.unparseableStart += 1;
			continue;
		}
		if (!isInWindow(window, s.startedAt)) continue;
		classifySession(t, file, s);
	}
	return t;
}

/**
 * @param {{ dirs: string[], unreadableDirs: string[], opts: ReturnType<typeof parseArgs>, t: Tally }} report
 */
function printReport({ dirs, unreadableDirs, opts, t }) {
	writeFd(1, `Corpus: ${dirs.join(", ")}\n`);
	if (unreadableDirs.length > 0)
		writeFd(
			1,
			`  (${unreadableDirs.length} directory(ies) unreadable, excluded: ${unreadableDirs.join("; ")})\n`,
		);
	writeFd(1, `Window: ${opts.window.label}, half-open\n`);
	writeFd(1, `/implement sessions: ${t.total} (${t.opusCount} opus)\n`);
	writeFd(1, `  hard carve-out (widened list): ${t.hard}\n`);
	writeFd(1, `  adjacent only: ${t.adjacentOnly}\n`);
	writeFd(1, `  plain miss: ${t.plainMiss}\n`);
	if (t.unreadableFiles)
		writeFd(1, `  (${t.unreadableFiles} transcript(s) unreadable, excluded)\n`);
	if (t.capped)
		writeFd(
			1,
			`  (${t.capped} transcript(s) capped before a <command-name> block turned up, so their command is unread)\n`,
		);
	if (t.unparseableStart)
		writeFd(
			1,
			`  (${t.unparseableStart} /implement session(s) carry no parseable start timestamp, excluded from the window)\n`,
		);
	if (t.misses.length > 0) {
		writeFd(1, "\nPlain-miss sessions:\n");
		for (const r of t.misses)
			writeFd(1, `  ${r.file}  paths=${JSON.stringify(r.paths.slice(0, 3))}\n`);
	}
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const dirs = opts.dir ? [opts.dir] : projectDirs();

	const {
		found,
		unreadable: unreadableDirs,
		absent: absentDirs,
	} = listTranscripts(dirs);

	if (unreadableDirs.length + absentDirs.length === dirs.length) {
		writeFd(
			2,
			`Cannot read any corpus directory (${[...unreadableDirs, ...absentDirs.map((d) => `${d} (absent)`)].join("; ")}). ` +
				"This is a broken read, NOT a low miss count.\n",
		);
		process.exit(2);
	}

	const files = oneCopyEach(found);

	const t = tallySessions(files, opts.window);

	printReport({ dirs, unreadableDirs, opts, t });
}

main();
