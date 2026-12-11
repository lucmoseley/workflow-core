const { caught } = require("./caught.js");
const { isInOtherRepo } = require("./issue-ref.mts");
const { citedIssues } = require("./cited-issues.js");
const { execGit } = require("./git.js");
const {
	QUEUE_HEADS,
	REMOTE,
	VERIFIED_BRANCH,
	queueNameOf,
} = require("./landing-refs.js");
const { unlandedOf } = require("./unlanded-commits.js");

/** @typedef {(args: string[]) => string} Git */
/** @typedef {{main: string, queued: {name: string, sha: string}[]}} QueueHeads */
/** @typedef {{ok: true, issues: ReadonlySet<number>} | {ok: false, why: string}} QueuedRead */

// guess, workflow-core#5965
const QUEUE_READ_TIMEOUT_MS = 60 * 1000;
const MAIN_HEAD = `refs/heads/${VERIFIED_BRANCH}`;
const RECORD = "\x1e";

/**
 * @param {Git} git
 * @returns {QueueHeads|null}
 */
function readQueueHeads(git) {
	const heads = git(["ls-remote", REMOTE, MAIN_HEAD, `${QUEUE_HEADS}*`])
		.split("\n")
		.map((line) => line.split("\t"))
		.filter(([sha, ref]) => sha && ref);
	const queued = heads.flatMap(([sha, ref]) =>
		sha && ref?.startsWith(QUEUE_HEADS)
			? [{ name: queueNameOf(ref), sha }]
			: [],
	);
	if (queued.length === 0) return null;
	const main = heads.find(([, ref]) => ref === MAIN_HEAD)?.[0];
	if (main === undefined) throw new Error(`${REMOTE} has no ${MAIN_HEAD}`);
	return { main, queued };
}

/**
 * @param {Git} git
 * @param {QueueHeads} heads
 */
const fetchHeads = (git, { main, queued }) =>
	git([
		"fetch",
		"-q",
		"--no-tags",
		"--no-write-fetch-head",
		REMOTE,
		main,
		...queued.map((q) => q.sha),
	]);

/**
 * @param {Git} git
 * @returns {QueueHeads|null}
 */
function readFetchedHeads(git) {
	const heads = readQueueHeads(git);
	if (heads === null) return null;
	try {
		fetchHeads(git, heads);
		return heads;
	} catch {
		const again = readQueueHeads(git);
		if (again !== null) fetchHeads(git, again);
		return again;
	}
}

/**
 * @param {Git} git
 * @returns {Set<number>}
 */
function readQueuedCitedIssues(git) {
	const heads = readFetchedHeads(git);
	if (heads === null) return new Set();
	const { main, queued } = heads;
	/** @type {Map<string, {at: string, subject: string}>} */
	const candidates = new Map();
	/** @type {Map<string, Set<number>>} */
	const cites = new Map();
	const log = git([
		"log",
		`--format=%H%x00%at%x00%s%x00%B${RECORD}`,
		...queued.map((q) => q.sha),
		"--not",
		main,
	]);
	for (const record of log.split(RECORD)) {
		const [sha, at, subject, message] = record.trim().split("\0");
		if (!sha || !at || subject === undefined) continue;
		const cited = citedIssues(message ?? subject);
		if (cited.size === 0) continue;
		candidates.set(sha, { at, subject });
		cites.set(sha, cited);
	}
	if (candidates.size === 0) return new Set();
	return new Set(
		unlandedOf(git, main, candidates).flatMap((c) => [
			...(cites.get(c.sha) ?? []),
		]),
	);
}

/**
 * @param {string} root
 * @returns {Git}
 */
const liveGit = (root) => (args) =>
	String(
		execGit(["-C", root, ...args], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: QUEUE_READ_TIMEOUT_MS,
		}),
	);

/**
 * @param {unknown} e
 * @returns {string}
 */
const firstErrLine = (e) => {
	const err = caught(e);
	const text = err.stderr?.trim() || err.message;
	const fatal = text.match(/^(?:fatal|error): .*$/m);
	if (fatal) return fatal[0];
	const nl = text.indexOf("\n");
	return nl === -1 ? text : text.slice(0, nl);
};

/**
 * @param {string} root
 * @param {Git} [git]
 * @returns {QueuedRead}
 */
function readQueuedCitations(root, git = liveGit(root)) {
	try {
		return { ok: true, issues: readQueuedCitedIssues(git) };
	} catch (e) {
		return { ok: false, why: firstErrLine(e) };
	}
}

/**
 * @param {QueuedRead} read
 * @param {string|null} ownRepo
 * @param {(line: string) => void} warn
 * @returns {(ref: import("./issue-ref.mts").IssueRef) => boolean}
 */
function buildIsQueued(read, ownRepo, warn) {
	if (read.ok)
		return (ref) => !isInOtherRepo(ref, ownRepo) && read.issues.has(ref.number);
	warn(
		`WARNING: could not read the queue refs (${read.why}); a closed blocker whose commits are queued but not on main counts as cleared this run.\n`,
	);
	return () => false;
}

module.exports = {
	buildIsQueued,
	firstErrLine,
	liveGit,
	readFetchedHeads,
	readQueuedCitations,
};
