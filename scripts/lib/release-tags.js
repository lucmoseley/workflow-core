const { commitSha, readCommitOrBroken } = require("./commit-sha.js");
const { execGit, spawnGitSync } = require("./git.js");
const { RENDERED_FROM, sortedReleaseTags } = require("./release-tag-shape.mts");

/**
 * @param {string} root
 * @returns {string[]}
 */
function readReleaseTags(root) {
	return sortedReleaseTags(
		execGit(["tag", "--list", "v*"], {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		})
			.trim()
			.split("\n"),
	);
}

/**
 * @param {string} root
 * @returns {string|null}
 */
const readLatestTag = (root) => readReleaseTags(root).at(-1) ?? null;

/**
 * @param {string} root
 * @param {string} tag
 * @param {string} sha
 * @returns {{carries: boolean} | {unread: string}}
 */
function readTagCarry(root, tag, sha) {
	const message = execGit(["log", "-1", "--format=%B", tag], {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	const source = RENDERED_FROM.exec(String(message))?.[1];
	if (!source)
		return { unread: `${tag}: its message carries no rendered-from line` };
	if (commitSha(root, source) === null)
		return { unread: `${tag}: its source ${source} is not in this clone` };
	const r = spawnGitSync(["merge-base", "--is-ancestor", sha, source], {
		cwd: root,
		stdio: "ignore",
	});
	if (r.status === 0 || r.status === 1) return { carries: r.status === 0 };
	throw new Error(`git merge-base failed on ${tag}'s source ${source}`);
}

/** @param {string} root @param {string[]} args */
const gitOut = (root, args) =>
	String(
		execGit(args, {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		}),
	).trim();

/**
 * @param {string} root
 * @param {string} tag
 * @returns {number}
 */
const readCutTime = (root, tag) =>
	Number(
		gitOut(root, [
			"for-each-ref",
			"--format=%(creatordate:unix)",
			`refs/tags/${tag}`,
		]),
	);

/**
 * @param {string} root
 * @returns {import("./release-lag").GitPort}
 */
const buildReleaseLagPort = (root) => ({
	sourceOf: (tag) =>
		RENDERED_FROM.exec(gitOut(root, ["log", "-1", "--format=%B", tag]))?.[1] ??
		null,
	hasCommit: (sha) => readCommitOrBroken(sha, root) !== null,
	count: (range) => Number(gitOut(root, ["rev-list", "--count", range])),
	time: (rev) => Number(gitOut(root, ["log", "-1", "--format=%ct", rev])),
});

module.exports = {
	readTagCarry,
	readLatestTag,
	readReleaseTags,
	readCutTime,
	buildReleaseLagPort,
};
