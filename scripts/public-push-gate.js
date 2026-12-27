#!/usr/bin/env node
// cli-args-exempt: workflow-core#5540
const fs = require("node:fs");
const { resolveKey } = require("./lib/workflow-core-config.js");
const {
	names,
	readTrackerRemotes,
	fetchTrackerCommand,
} = require("./lib/tracker-remotes.js");
const { isZeroSha, parseRefLines } = require("./lib/push-refs.js");
const {
	buildUnchecked,
	refuse,
	runPrePushGate,
} = require("./lib/pre-push-gate.js");
const { caught } = require("./lib/caught.js");
const { execGit, spawnGitSync } = require("./lib/git.js");

const unchecked = buildUnchecked(
	"public-push-gate",
	"tracker history in the push",
);

/** @param {string} stdin */
const parsePushedShas = (stdin) =>
	parseRefLines(stdin)
		.map(({ sha }) => sha)
		.filter((sha) => !isZeroSha(sha));

/** @param {string[]} args @param {string} [input] */
const readGitLines = (args, input) =>
	execGit(args, { encoding: "utf8", input }).split("\n").filter(Boolean);

/** @param {string[]} remotes */
const readRefsOf = (remotes) =>
	readGitLines([
		"for-each-ref",
		"--format=%(refname)",
		...remotes.map((r) => `refs/remotes/${r}/`),
	]);

// A shallow store can hold tracker commits without their root: https://git-scm.com/docs/shallow
const readShallowBoundary = () => {
	const file = execGit(["rev-parse", "--git-path", "shallow"], {
		encoding: "utf8",
	}).trim();
	return fs.existsSync(file)
		? fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
		: [];
};

/**
 * @param {string} sha
 * @param {string[]} refs
 */
function hasSharedHistory(sha, refs) {
	const { status } = spawnGitSync(
		["--no-replace-objects", "merge-base", sha, ...refs],
		{ stdio: "ignore" },
	);
	if (status === 0) return true;
	if (status === 1) return false;
	throw new Error(`git merge-base ${sha} exited ${status}`);
}

/** @param {string[]} roots */
const hasTrackerRoot = (roots) =>
	readGitLines(
		["--no-replace-objects", "cat-file", "--batch-check"],
		`${roots.join("\n")}\n`,
	).some((line) => !line.endsWith(" missing"));

/** @param {string[]} shas @param {string[]} roots */
function readUnrecordedRoots(shas, roots) {
	const boundary = readShallowBoundary();
	return readGitLines([
		"--no-replace-objects",
		"rev-list",
		"--max-parents=0",
		...shas,
	]).filter((sha) => !roots.includes(sha) && !boundary.includes(sha));
}

/** @param {string[]} lines */
function refuseLines(lines) {
	return refuse([...lines, ""].join("\n"));
}

/**
 * @param {string[]} remotes
 * @param {string} tracker
 * @param {string} url
 */
function refuseUnfetched(remotes, tracker, url) {
	return refuseLines([
		`pre-push: refused — this pushes to ${url}, not the tracker ${tracker}, and no fetched remote here holds the tracker's history to tell it apart (workflow-core#1954).`,
		`Fetch it and push again: ${fetchTrackerCommand(remotes, tracker)}`,
	]);
}

/** @param {string} tracker @param {string} url */
function refuseShallow(tracker, url) {
	return refuseLines([
		`pre-push: refused — this pushes to ${url}, not the tracker ${tracker}, from a shallow clone with no tracker ref fetched, which may hold tracker commits without their root (workflow-core#1954).`,
		"Deepen it and push again: git fetch --unshallow origin",
	]);
}

/**
 * @param {string[] | undefined} roots
 * @param {string[]} remotes
 * @param {string} tracker
 * @param {string} url
 * @returns {number}
 */
function judgeUnfetched(roots, remotes, tracker, url) {
	if (roots === undefined || hasTrackerRoot(roots))
		return refuseUnfetched(remotes, tracker, url);
	return readShallowBoundary().length === 0 ? 0 : refuseShallow(tracker, url);
}

/**
 * @param {string} stdin
 * @param {string} url
 * @param {string} tree
 * @returns {number}
 */
function judge(stdin, url, tree) {
	let codeRepo;
	let tracker;
	let roots;
	try {
		codeRepo = resolveKey("codeRepo", { root: tree, rev: "HEAD" });
		tracker = resolveKey("tracker", { root: tree, rev: "HEAD" });
		roots = resolveKey("trackerRoots", { root: tree, rev: "HEAD" });
	} catch (e) {
		unchecked(
			`could not read the code repo and tracker (${caught(e).message})`,
		);
		return 0;
	}
	if (typeof codeRepo !== "string" || codeRepo === tracker) return 0;
	if (typeof tracker !== "string") {
		unchecked(`no tracker names the history to keep off ${codeRepo}`);
		return 0;
	}
	const shas = parsePushedShas(stdin);
	if (shas.length === 0) return 0;
	if (names(url, tracker))
		return roots === undefined ? 0 : judgeTrackerPush(shas, roots, tracker);
	let leaking;
	try {
		const remotes = readTrackerRemotes(tracker);
		// `git for-each-ref` with no pattern lists every ref:
		// https://git-scm.com/docs/git-for-each-ref
		const refs = remotes.length === 0 ? [] : readRefsOf(remotes);
		if (refs.length === 0) return judgeUnfetched(roots, remotes, tracker, url);
		leaking = shas.filter((sha) => hasSharedHistory(sha, refs));
	} catch (e) {
		return refuseLines([
			`pre-push: refused — this pushes to ${url}, not the tracker ${tracker}, and git could not say whether it carries the tracker's history (${caught(e).message}).`,
			"Fix the git fault and push again; a push off the tracker is never let through unjudged (workflow-core#1954).",
		]);
	}
	if (leaking.length === 0) return 0;
	return refuseLines([
		`pre-push: refused — ${leaking.join(", ")} shares history with the private tracker ${tracker}, and pushing it to ${url} would publish that history (workflow-core#1954).`,
		"Rebuild the work on the public repo's main: git fetch origin && git rebase --onto origin/main <base> <branch>, where <base> is the tracker commit the work started from.",
	]);
}

/**
 * @param {string[]} shas
 * @param {string[]} roots
 * @param {string} tracker
 * @returns {number}
 */
function judgeTrackerPush(shas, roots, tracker) {
	let added;
	try {
		added = readUnrecordedRoots(shas, roots);
	} catch (e) {
		return refuseLines([
			`pre-push: refused — git could not list the root commits this push gives the tracker ${tracker} (${caught(e).message}).`,
			`Fix the git fault and push again; a clone off the tracker passes this gate only while "trackerRoots" names every tracker root.`,
		]);
	}
	if (added.length === 0) return 0;
	return refuseLines([
		`pre-push: refused — this push gives the tracker ${tracker} the root commit(s) ${added.join(", ")}, which "trackerRoots" in .claude/workflow-core.json does not name.`,
		`Add each to "trackerRoots" and commit it, then push again: a clone that has never fetched the tracker passes this gate only while that list names every tracker root.`,
	]);
}

process.exitCode = runPrePushGate(unchecked, (stdin, tree) =>
	judge(stdin, process.argv[2] ?? "", tree),
);
