const fs = require("node:fs");
const path = require("node:path");
const { gitOutcome } = require("./git.js");

/**
 * @typedef {"rebase" | "rebase-apply" | "am" | "cherry-pick" | "revert" | "merge"} Operation
 * @typedef {{ marker: string, operation: Operation }} InProgress
 */

/** @type {readonly InProgress[]} */
const IN_PROGRESS = [
	{ marker: "rebase-merge", operation: "rebase" },
	{ marker: "rebase-apply/rebasing", operation: "rebase-apply" },
	{ marker: "rebase-apply", operation: "am" },
	{ marker: "CHERRY_PICK_HEAD", operation: "cherry-pick" },
	{ marker: "REVERT_HEAD", operation: "revert" },
	{ marker: "MERGE_HEAD", operation: "merge" },
];

/**
 * @param {(marker: string) => string | undefined} locate
 * @returns {InProgress[]}
 */
function readStanding(locate) {
	const found = IN_PROGRESS.filter(({ marker }) => {
		const at = locate(marker);
		return at !== undefined && fs.existsSync(at);
	});
	return found.filter(
		(e) =>
			e.operation !== "am" ||
			!found.some((f) => f.operation === "rebase-apply"),
	);
}

/**
 * @param {string} gitDir
 */
const readInProgressAt = (gitDir) =>
	gitDir ? readStanding((marker) => path.join(gitDir, marker)) : [];

/**
 * @param {string} dir
 * @param {{ timeout?: number }} [opts]
 * @returns {{ ok: true, operations: InProgress[] } | { ok: false, why: string }}
 */
function readInProgress(dir, { timeout } = {}) {
	const r = gitOutcome(
		[
			"-C",
			dir,
			"rev-parse",
			"--path-format=absolute",
			...IN_PROGRESS.flatMap(({ marker }) => ["--git-path", marker]),
		],
		[],
		undefined,
		timeout,
	);
	if (!r.ok)
		return { ok: false, why: `git rev-parse --git-path failed: ${r.why}` };
	const paths = r.out.split("\n");
	const byMarker = new Map(
		IN_PROGRESS.map(({ marker }, i) => [marker, paths[i]]),
	);
	return {
		ok: true,
		operations: readStanding((marker) => byMarker.get(marker) || undefined),
	};
}

/**
 * @param {string} dir
 * @param {{ timeout?: number }} [opts]
 * @returns {boolean | null}
 */
function readMidSequence(dir, opts) {
	const r = readInProgress(dir, opts);
	return r.ok ? r.operations.length > 0 : null;
}

module.exports = {
	IN_PROGRESS,
	readInProgress,
	readInProgressAt,
	readMidSequence,
};
