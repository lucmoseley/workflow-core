#!/usr/bin/env node

const fs = require("node:fs");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");
const { orFallback } = require("./lib/caught.js");
const { readJsonl } = require("./lib/jsonl.js");
const path = require("node:path");
const { failureReason } = require("./lib/check");
const { flagValue, parseOrExit } = require("./lib/cli-args");
const { hostRoot } = require("./lib/host-root");
const { requiredGroup } = require("./lib/regex-group");
const { isTestKind } = require("./lib/test-kind");
const {
	fileOrRefresh,
	findTrackingIssuesByPrefix,
	openTrackingIssue,
} = require("./lib/tracking-issue");
const {
	archScanFault,
	readConfig,
	UPSTREAM_TRACKER,
} = require("./lib/workflow-core-config");
const { takesLabel } = require("./lib/takes-label");
const { execGit } = require("./lib/git.js");
const { FULL_SHA } = require("./lib/commit-sha.js");
const { buildStandaloneLine } = require("./lib/standalone-line.js");
const { runDailyReading } = require("./lib/daily-reading.js");

const RECORD = "docs/data/arch-scan-runs.jsonl";
// #1309
const DEFAULT_SINCE = "2026-09-21T00:00Z";
const HOT_COUNT = 10;
// #1310 guess
const PARTNER_COUNT = 3;
const NUMSTAT_RE = /^(\d+|-)\t(\d+|-)\t(.*)$/s;
const TITLE = "Architecture scan due";
const BUILD_PREFIX = "Architecture scan build:";
const LABEL = takesLabel("implement");

const CODE_EXT = /\.(?:js|mjs|cjs|ts|tsx|sh|py)$/;
const GENERATED = /\.(?:d\.ts|min\.js)$/;

const USAGE = `usage: node ${scriptPath("report-arch-scan-due.js")} [--dry-run | --hot-files <file> | --partners <file>]`;
const HOT_ROW_RE = /^ +(\d+) commits +([+-]\d+) {2}(.+)$/gm;
const WINDOW_RE =
	/^Window: since (.+) \(([^()]*)\) to ([0-9a-f]{40}) \([^()]*\)$/m;

/** @param {string} p */
const isCode = (p) =>
	(CODE_EXT.test(p) || p.startsWith(".husky/")) &&
	!isTestKind(p) &&
	!GENERATED.test(p) &&
	!p.startsWith(".agents/");

/**
 * @param {string[]} args
 * @returns {string}
 */
const git = (args) =>
	execGit(args, {
		cwd: hostRoot(),
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});

/** @returns {Array<Record<string, unknown>>} */
function readRecord() {
	const read = readJsonl(path.join(hostRoot(), RECORD));
	if (!read) return [];
	const [bad] = read.bad;
	if (bad !== undefined)
		throw new Error(`${RECORD}:${bad} is not a JSON object`);
	const [zeroed] = read.zeroed;
	if (zeroed !== undefined)
		throw new Error(`${RECORD}:${zeroed} holds a record zeroed by a crash`);
	return read.rows;
}

/**
 * @typedef {{ sha: string } | { date: string, from: string }} Start
 * @typedef {{ path: string, commits: number, net: number }} HotFile
 * @typedef {{ sha: string, time: number, message: string, files: Map<string, number> }} Commit
 * @typedef {import("./lib/tracking-issue").TrackingRow} Issue
 */

/**
 * @param {Array<Record<string, unknown>>} rows
 * @returns {Start}
 */
function windowStart(rows) {
	const scan = newestRow(rows, "scan");
	if (scan) {
		if (typeof scan.head !== "string" || !FULL_SHA.test(scan.head))
			throw new Error(`${RECORD}: the newest scan line has no full-sha "head"`);
		return { sha: scan.head };
	}
	const seed = newestRow(rows, "seed");
	if (seed) {
		if (typeof seed.since !== "string" || Number.isNaN(Date.parse(seed.since)))
			throw new Error(
				`${RECORD}: the newest seed line has no readable "since"`,
			);
		return { date: seed.since, from: "seed line" };
	}
	return { date: DEFAULT_SINCE, from: "default start" };
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {"seed" | "scan"} mode
 */
const newestRow = (rows, mode) => rows.findLast((r) => r?.mode === mode);

function readWindowEnd() {
	for (const ref of ["refs/remotes/origin/HEAD", "HEAD"]) {
		const sha = orFallback(
			() => git(["rev-parse", "--verify", "-q", ref]).trim(),
			undefined,
		);
		if (sha !== undefined) return { sha, ref };
	}
	throw new Error(
		"no commit to count to: neither origin's HEAD nor HEAD resolves",
	);
}

/**
 * @param {string} head
 * @param {string[]} exclude
 * @returns {Set<string>}
 */
function readCountedFiles(head, exclude) {
	const emptyTree = git(["hash-object", "-t", "tree", "/dev/null"]).trim();
	return new Set(
		git([
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			emptyTree,
			head,
			"--",
			".",
			...exclude.map((g) => `:(exclude,glob)${g}`),
		]).split("\0"),
	);
}

/**
 * @param {string} name
 * @param {Iterator<string>} tokens
 * @param {Map<string, string>} renamedTo
 * @returns {string}
 */
function numstatName(name, tokens, renamedTo) {
	if (name !== "") return renamedTo.get(name) ?? name;
	const from = tokens.next().value;
	const to = tokens.next().value;
	if (from === undefined || to === undefined)
		throw new Error("git log -z: a rename record ends before its two paths");
	const newest = renamedTo.get(to) ?? to;
	renamedTo.set(from, newest);
	return newest;
}

/**
 * @param {RegExpExecArray} m
 * @param {1 | 2} n
 */
function parseNumstatCount(m, n) {
	const g = requiredGroup(m, n, NUMSTAT_RE);
	return g === "-" ? 0 : Number(g);
}

/**
 * @param {Start} start
 * @param {string} head
 * @param {string[] | undefined} exclude
 * @returns {Commit[]}
 */
function readWindowCommits(start, head, exclude = []) {
	const range =
		"sha" in start
			? [`${start.sha}..${head}`]
			: [`--since=${start.date}`, head];
	const out = git([
		"log",
		"--numstat",
		"-M",
		"-z",
		"--format=%x01%H%x02%ct%x02%B%x02",
		...range,
	]);
	const counted = readCountedFiles(head, exclude);

	/** @type {Map<string, string>} */
	const renamedTo = new Map();
	/** @type {Commit[]} */
	const commits = [];
	/** @type {Map<string, number>} */
	let inCommit = new Map();

	const tokens = out.split("\0").values();
	for (const token of tokens) {
		const t = token.replace(/^\n/, "");
		if (t.startsWith("\x01")) {
			const [sha = "", time = "", message = ""] = t.slice(1).split("\x02");
			inCommit = new Map();
			commits.push({ sha, time: Number(time), message, files: inCommit });
			continue;
		}
		const m = NUMSTAT_RE.exec(t);
		if (!m) continue;
		const name = numstatName(
			requiredGroup(m, 3, NUMSTAT_RE),
			tokens,
			renamedTo,
		);
		if (!counted.has(name) || !isCode(name)) continue;
		inCommit.set(
			name,
			(inCommit.get(name) ?? 0) +
				parseNumstatCount(m, 1) -
				parseNumstatCount(m, 2),
		);
	}
	return commits;
}

/**
 * @param {Commit[]} commits
 * @returns {HotFile[]}
 */
function tally(commits) {
	/** @type {Map<string, HotFile>} */
	const files = new Map();
	for (const commit of commits)
		for (const [name, net] of commit.files) {
			const f = files.get(name) ?? { path: name, commits: 0, net: 0 };
			f.commits++;
			f.net += net;
			files.set(name, f);
		}
	return busiestFirst([...files.values()], HOT_COUNT);
}

/**
 * @template {{ path: string, commits: number }} T
 * @param {T[]} rows
 * @param {number} n
 * @returns {T[]}
 */
const busiestFirst = (rows, n) =>
	rows
		.toSorted((a, b) => b.commits - a.commits || a.path.localeCompare(b.path))
		.slice(0, n);

/**
 * @param {Commit[]} commits
 * @param {string} hot
 * @returns {Array<{ path: string, commits: number }>}
 */
function partnersOf(commits, hot) {
	/** @type {Map<string, number>} */
	const shared = new Map();
	for (const commit of commits) {
		if (!commit.files.has(hot)) continue;
		for (const name of commit.files.keys())
			if (name !== hot) shared.set(name, (shared.get(name) ?? 0) + 1);
	}
	return busiestFirst(
		[...shared].map(([p, n]) => ({ path: p, commits: n })),
		PARTNER_COUNT,
	);
}

function readArchScanConfig() {
	const c = readConfig();
	const file = path.relative(hostRoot(), c.file);
	const fault = archScanFault(c);
	if (fault) throw new Error(`${file}: ${fault}`);
	return c.archScan ?? {};
}

/**
 * @typedef {{ start: Start, end: { sha: string, ref: string }, hot: HotFile[],
 *   qualifying: Commit | null, build: Issue | null, openBuild: Issue | null,
 *   due: Issue | null }} Reading
 */

// #6104
/**
 * @param {Commit} c
 * @param {Issue | null} build
 */
function qualifies(c, build) {
	if (c.files.size === 0) return false;
	if (!build) return true;
	if (new RegExp(`#${build.number}(?!\\d)`).test(c.message)) return false;
	return build.closedAt === null || c.time * 1000 > Date.parse(build.closedAt);
}

/**
 * @param {{ exclude?: string[] }} config
 * @param {Array<Record<string, unknown>>} rows
 * @returns {Reading}
 */
function measure(config, rows) {
	const start = windowStart(rows);
	const end = readWindowEnd();
	const commits = readWindowCommits(start, end.sha, config.exclude);
	const builds = findTrackingIssuesByPrefix(
		{ titlePrefix: BUILD_PREFIX },
		"all",
	);
	const build = builds.reduce(
		(/** @type {Issue | null} */ a, b) => (a && a.number > b.number ? a : b),
		null,
	);
	return {
		start,
		end,
		hot: tally(commits),
		qualifying: commits.find((c) => qualifies(c, build)) ?? null,
		build,
		openBuild: builds.find((b) => b.closedAt === null) ?? null,
		due: openTrackingIssue({ title: TITLE }),
	};
}

/** @param {Start} start */
const buildSinceText = (start) =>
	"sha" in start
		? `${start.sha} (newest scan line)`
		: `${start.date} (${start.from})`;

/** @param {Reading} reading */
const buildActiveSinceText = ({ start, build }) =>
	build?.closedAt
		? `${buildSinceText(start)}, and after #${build.number} closed at ${build.closedAt}`
		: buildSinceText(start);

/** @param {Commit} c */
const commitText = (c) =>
	`${c.sha} (${new Date(c.time * 1000).toISOString()}) ${c.message.split("\n")[0]}`;

/**
 * @param {Reading} reading
 * @returns {{ act: "file" | "refresh" | "nothing", why: string }}
 */
function verdict(reading) {
	const { openBuild, qualifying, due } = reading;
	if (openBuild)
		return {
			act: "nothing",
			why: `#${openBuild.number} is an open build ticket, "${openBuild.title}"`,
		};
	if (!qualifying)
		return {
			act: "nothing",
			why: `no non-test code commit since ${buildActiveSinceText(reading)}`,
		};
	const commit = `${qualifying.sha} is a non-test code commit since ${buildActiveSinceText(reading)}`;
	if (due)
		return {
			act: "refresh",
			why: `${commit}, and the due issue #${due.number} is open`,
		};
	return { act: "file", why: `${commit}, and no architecture item is open` };
}

/** @param {Reading} reading */
function pendingText({ openBuild, due }) {
	if (openBuild)
		return `Pending: #${openBuild.number}, the open build ticket "${openBuild.title}"`;
	if (due) return `Pending: #${due.number}, the open due issue`;
	return "Pending: none";
}

/** @param {number} n */
const signed = (n) => (n >= 0 ? `+${n}` : String(n));

/** @param {HotFile} f */
const hotRow = (f) =>
	`  ${String(f.commits).padStart(5)} commits  ${signed(f.net).padStart(7)}  ${f.path}`;

const WOULD = {
	file: "would file the due issue",
	refresh: "would refresh the due issue",
	nothing: "would file nothing",
};

function dryRun() {
	const config = readArchScanConfig();
	const reading = measure(config, readRecord());
	const { act, why } = verdict(reading);
	const lines = [
		`Window: since ${buildSinceText(reading.start)} to ${reading.end.sha} (${reading.end.ref})`,
		"",
		`Hot files, the ${HOT_COUNT} code files with the most commits:`,
		...reading.hot.map(hotRow),
		...(reading.hot.length > 0
			? []
			: ["  (no code file changed in the window)"]),
		"",
		reading.qualifying
			? `Qualifying commit: ${commitText(reading.qualifying)}`
			: `Qualifying commit: none since ${buildActiveSinceText(reading)}`,
		pendingText(reading),
		`A filing run ${WOULD[act]}: ${why}.`,
		"Dry run: nothing filed.",
	];
	writeFd(1, `${lines.join("\n")}\n`);
}

/** @param {Reading} reading @param {Commit} qualifying */
function body(reading, qualifying) {
	return [
		"Filed automatically by `scripts/report-arch-scan-due.js`, which reads this repo once a day at session start and rewrites this body at each reading while this issue is open. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		"## A non-test code commit has landed since the last architecture run",
		"",
		`Window: since ${buildSinceText(reading.start)} to ${reading.end.sha}.`,
		"",
		`Qualifying commit: ${commitText(qualifying)}`,
		"",
		`The ${HOT_COUNT} code files with the most commits in the window:`,
		"",
		"| Commits | Net lines | File |",
		"| --- | --- | --- |",
		...reading.hot.map(
			(f) => `| ${f.commits} | ${signed(f.net)} | \`${f.path}\` |`,
		),
		"",
		"## What to do",
		"",
		`From this repo's own checkout, run the \`architecture-scan\` skill with this issue's number: \`scan <this issue>\`. It files one \`${BUILD_PREFIX}\` ticket at most, for the run's strongest candidate, appends a \`scan\` line to \`${RECORD}\` and closes this issue.`,
		"",
		"Closed without a scan, this issue is filed again at the next daily reading, whose window still starts at the last scan.",
		"",
		buildStandaloneLine(
			`the architecture-scan counter's active-day trigger (${UPSTREAM_TRACKER}#6103).`,
		),
	].join("\n");
}

/** @returns {string} */
function fileRun() {
	const config = readArchScanConfig();
	const reading = measure(config, readRecord());
	const { act, why } = verdict(reading);
	if (act === "nothing" || !reading.qualifying) return `${why}: nothing filed.`;
	return `${why}. ${fileOrRefresh({ title: TITLE, labels: [LABEL], body: body(reading, reading.qualifying) }).text}`;
}

function daily() {
	runDailyReading({
		script: __filename,
		stamp: ".arch-scan-read",
		read: fileRun,
	});
}

/**
 * @param {string} file
 * @returns {{ text: string, hot: HotFile[] }}
 */
function readSavedRun(file) {
	if (!fs.existsSync(file))
		throw new Error(`${file} does not exist — ${buildSaveHint(file)}`);
	const text = fs.readFileSync(file, "utf8");
	const hot = [...text.matchAll(HOT_ROW_RE)].map((m) => ({
		path: requiredGroup(m, 3, HOT_ROW_RE),
		commits: Number(requiredGroup(m, 1, HOT_ROW_RE)),
		net: Number(requiredGroup(m, 2, HOT_ROW_RE)),
	}));
	if (hot.length === 0)
		throw new Error(
			`${file} holds no hot-file row of a --dry-run output — ${buildSaveHint(file)}`,
		);
	return { text, hot };
}

/** @param {string} file */
const buildSaveHint = (file) =>
	`save one with: node ${scriptPath("report-arch-scan-due.js")} --dry-run > ${file}`;

/** @param {string} file */
function hotFiles(file) {
	writeFd(1, `${JSON.stringify(readSavedRun(file).hot)}\n`);
}

/** @param {string} file */
function partners(file) {
	const { text, hot } = readSavedRun(file);
	const m = WINDOW_RE.exec(text);
	if (!m)
		throw new Error(
			`${file} holds no Window line of a --dry-run output — ${buildSaveHint(file)}`,
		);
	const since = requiredGroup(m, 1, WINDOW_RE);
	/** @type {Start} */
	const start = FULL_SHA.test(since)
		? { sha: since }
		: { date: since, from: requiredGroup(m, 2, WINDOW_RE) };
	const commits = readWindowCommits(
		start,
		requiredGroup(m, 3, WINDOW_RE),
		readArchScanConfig().exclude,
	);
	writeFd(
		1,
		`${JSON.stringify(hot.map((f) => ({ path: f.path, partners: partnersOf(commits, f.path) })))}\n`,
	);
}

/**
 * @type {Record<string, { kind: "boolean" | "value", run: (value: string) => void }>}
 */
const MODES = {
	"--dry-run": { kind: "boolean", run: () => dryRun() },
	"--hot-files": { kind: "value", run: hotFiles },
	"--partners": { kind: "value", run: partners },
};

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: Object.fromEntries(
			Object.entries(MODES).map(([f, { kind }]) => [f, kind]),
		),
	});
	const named = Object.entries(MODES).filter(([f]) => f in flags);
	if (named.length > 1) {
		writeFd(2, `Name one mode at most.\n\n${USAGE}\n`);
		process.exit(2);
	}
	const [mode] = named;
	if (mode === undefined) return daily();
	const [flag, { run }] = mode;
	try {
		run(flagValue(flags, flag) ?? "");
	} catch (e) {
		writeFd(2, `BROKEN: ${failureReason(e)}\n`);
		process.exit(2);
	}
}

if (require.main === module) main();
