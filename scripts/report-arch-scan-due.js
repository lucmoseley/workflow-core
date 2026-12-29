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
const { CODE_EXTENSION } = require("./lib/code-file-ext.mts");
const { escapeRe, requiredGroup } = require("./lib/regex-group.mts");
const { isTestKindOrCollectedTest } = require("./lib/test-kind.mts");
const {
	fileOrRefresh,
	findTrackingIssuesByPrefix,
	openTrackingIssue,
} = require("./lib/tracking-issue");
const {
	archScanFault,
	readConfig,
	resolveKey,
	UPSTREAM_TRACKER,
} = require("./lib/workflow-core-config");
const { takesLabel } = require("./lib/takes-label");
const { originLabel } = require("./lib/issue-origin");
const { EMPTY_TREE, execGit } = require("./lib/git.js");
const { FULL_SHA } = require("./lib/commit-sha.js");
const { buildStandaloneLine } = require("./lib/standalone-line.js");
const { runDailyReading } = require("./lib/periodic-reading.js");

const RECORD = "docs/data/arch-scan-runs.jsonl";
// workflow-core#1309
const DEFAULT_SINCE = "2026-09-21T00:00Z";
const HOT_COUNT = 10;
// workflow-core#1310 guess
const PARTNER_COUNT = 3;
const NUMSTAT_RE = /^(\d+|-)\t(\d+|-)\t(.*)$/s;
const TITLE = "Architecture scan due";
const BUILD_PREFIX = "Architecture scan build:";
const LABEL = takesLabel("implement");

const GENERATED = /\.(?:d\.[cm]?ts|min\.js)$/;

const USAGE = `usage: node ${scriptPath("report-arch-scan-due.js")} [--dry-run | --hot-files <file> | --partners <file>]`;
const HOT_ROW_RE = /^ +(\d+) commits +([+-]\d+) {2}(.+)$/gm;
const WINDOW_RE =
	/^Window: since (.+) \(([^()]*)\) to ([0-9a-f]{40}) \([^()]*\)$/m;

/** @param {string} p */
const isCode = (p) =>
	(CODE_EXTENSION.test(p) || p.startsWith(".husky/")) &&
	!isTestKindOrCollectedTest(p) &&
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
	return new Set(
		git([
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			EMPTY_TREE,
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
 * @param {string[]} exclude
 * @returns {Commit[]}
 */
function readWindowCommits(start, head, exclude) {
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
			const [sha, time, message] = t.slice(1).split("\x02");
			if (!sha || !time || message === undefined)
				throw new Error(
					`git log: a commit header lacks its sha, time or message: ${JSON.stringify(t)}`,
				);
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

/** @returns {{ exclude: string[] }} */
function readArchScanConfig() {
	const c = readConfig();
	const file = path.relative(hostRoot(), c.file);
	const fault = archScanFault(c);
	if (fault) throw new Error(`${file}: ${fault}`);
	return { exclude: c.archScan?.exclude ?? [] };
}

/**
 * @typedef {{ kind: "build" | "due", issue: Issue, line: string }} Pending
 * @typedef {{ start: Start, end: { sha: string, ref: string }, hot: HotFile[],
 *   qualifying: Commit | null, build: Issue | null, pending: Pending | null }} Reading
 * @typedef {{ act: "nothing", why: string }
 *   | { act: "file" | "refresh", why: string, commit: Commit }} Verdict
 */

/**
 * @param {string} closedAt
 * @param {string} end
 * @returns {Set<string>}
 */
function readLandedAfter(closedAt, end) {
	const before = git([
		"rev-list",
		"--first-parent",
		"-n1",
		`--before=${closedAt}`,
		end,
	]).trim();
	return new Set(
		git(["rev-list", before ? `${before}..${end}` : end])
			.split("\n")
			.filter(Boolean),
	);
}

// workflow-core#6104
/**
 * @param {number} number
 * @param {string | undefined} tracker
 */
function buildTicketRefRe(number, tracker) {
	const own = tracker ? `|(?<=(?<![\\w./-])${escapeRe(tracker)})` : "";
	return new RegExp(`(?:(?<![\\w/])${own})#${number}(?!\\d)`, "i");
}

// workflow-core#6104
/**
 * @param {Commit} c
 * @param {RegExp | null} buildRef
 * @param {Set<string> | null} landedAfterClose
 */
function isQualifying(c, buildRef, landedAfterClose) {
	if (c.files.size === 0) return false;
	if (buildRef?.test(c.message)) return false;
	return landedAfterClose === null || landedAfterClose.has(c.sha);
}

/** @returns {Reading} */
function readScanState() {
	const config = readArchScanConfig();
	const start = windowStart(readRecord());
	const end = readWindowEnd();
	const commits = readWindowCommits(start, end.sha, config.exclude);
	const builds = findTrackingIssuesByPrefix(
		{ titlePrefix: BUILD_PREFIX, label: originLabel("architecture-scan") },
		"all",
	);
	const build = builds.reduce(
		(/** @type {Issue | null} */ a, b) => (a && a.number > b.number ? a : b),
		null,
	);
	const buildRef =
		build && buildTicketRefRe(build.number, resolveKey("tracker"));
	const landed = build?.closedAt
		? readLandedAfter(build.closedAt, end.sha)
		: null;
	return {
		start,
		end,
		hot: tally(commits),
		qualifying: commits.find((c) => isQualifying(c, buildRef, landed)) ?? null,
		build,
		pending: readPending(builds),
	};
}

/**
 * @param {Issue[]} builds
 * @returns {Pending | null}
 */
function readPending(builds) {
	const open = builds.find((b) => b.closedAt === null);
	if (open)
		return {
			kind: "build",
			issue: open,
			line: `#${open.number}, the open build ticket "${open.title}"`,
		};
	const due = openTrackingIssue({ title: TITLE });
	if (due)
		return {
			kind: "due",
			issue: due,
			line: `#${due.number}, the open due issue`,
		};
	return null;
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
const buildCommitLine = (c) =>
	`${c.sha} (${new Date(c.time * 1000).toISOString()}) ${c.message.split("\n")[0]}`;

/**
 * @param {Reading} reading
 * @returns {Verdict}
 */
function verdict(reading) {
	const { pending, qualifying } = reading;
	if (pending?.kind === "build")
		return { act: "nothing", why: `${pending.line} holds the repo` };
	if (!qualifying)
		return {
			act: "nothing",
			why: `no non-test code commit since ${buildActiveSinceText(reading)}`,
		};
	const why = `${qualifying.sha} is a non-test code commit since ${buildActiveSinceText(reading)}`;
	if (pending)
		return {
			act: "refresh",
			why: `${why}, and the due issue #${pending.issue.number} is open`,
			commit: qualifying,
		};
	return {
		act: "file",
		why: `${why}, and no architecture item is open`,
		commit: qualifying,
	};
}

/** @param {number} n */
const signed = (n) => (n >= 0 ? `+${n}` : String(n));

/** @param {HotFile} f */
const hotRow = (f) =>
	`  ${String(f.commits).padStart(5)} commits  ${signed(f.net).padStart(7)}  ${f.path}`;

const FILING_RUN_WOULD = {
	file: "would file the due issue",
	refresh: "would refresh the due issue",
	nothing: "would file nothing",
};

function dryRun() {
	const reading = readScanState();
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
			? `Qualifying commit: ${buildCommitLine(reading.qualifying)}`
			: `Qualifying commit: none since ${buildActiveSinceText(reading)}`,
		`Pending: ${reading.pending?.line ?? "none"}`,
		`A filing run ${FILING_RUN_WOULD[act]}: ${why}.`,
		"Dry run: nothing filed.",
	];
	writeFd(1, `${lines.join("\n")}\n`);
}

/** @param {Reading} reading @param {Commit} qualifying */
function buildBody(reading, qualifying) {
	return [
		"Filed automatically by `scripts/report-arch-scan-due.js`, which reads this repo once a day at session start and rewrites this body at each reading while this issue is open. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.", // ruling:R7738-419
		"",
		"## A non-test code commit has landed since the last architecture run", // ruling:R7738-421 ruling:R7738-436 ruling:R7738-885
		"",
		`Window: since ${buildSinceText(reading.start)} to ${reading.end.sha}.`,
		"",
		`Qualifying commit, since ${buildActiveSinceText(reading)}: ${buildCommitLine(qualifying)}`,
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
		`Paths: ${RECORD}`,
		buildStandaloneLine(
			`the architecture-scan counter's active-day trigger (${UPSTREAM_TRACKER}workflow-core#6103).`,
		),
	].join("\n");
}

/** @returns {string} */
function fileRun() {
	const reading = readScanState();
	const v = verdict(reading);
	if (v.act === "nothing") return `${v.why}: nothing filed.`;
	return `${v.why}. ${fileOrRefresh({ title: TITLE, labels: [LABEL], body: buildBody(reading, v.commit) }).text}`;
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
