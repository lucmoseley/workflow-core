const { readCommit } = require("./commit-sha.js");
const {
	gitCommonDir,
	gitOrNull,
	gitReader,
	HOOK_GIT_TIMEOUT_MS,
} = require("./git.js");
const { parseFileAliases } = require("./git-alias.js");
const { readMainState } = require("./main-ref.js");
const { trimEndRun } = require("./trim-run.mts");

/**
 * @param {string} dir
 * @param {string[]} args
 */
const read = (dir, args) =>
	trimEndRun(
		gitOrNull(["-C", dir, ...args], { timeout: HOOK_GIT_TIMEOUT_MS }) ?? "",
		"\n",
	);

/**
 * @param {{ root: string }} env
 * @returns {import("./pull-form.js").PullFormPorts}
 */
const buildHostPorts = ({ root }) => ({
	pullFf: (dir) => read(dir, ["config", "--get", "pull.ff"]),
	currentBranch: (dir) =>
		read(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
	isCommit: (dir, word) => {
		const r = readCommit(gitReader(dir, HOOK_GIT_TIMEOUT_MS), word);
		return r.ok && r.sha !== null;
	},
	readFileAliases: (dir) => {
		const r = gitReader(dir, HOOK_GIT_TIMEOUT_MS)(
			["config", "-z", "--get-regexp", "^alias\\."],
			[1],
		);
		return r.ok ? parseFileAliases(r.out) : null;
	},
	isMainUnreadable: () => {
		const commonDir = gitCommonDir(root, { timeout: HOOK_GIT_TIMEOUT_MS });
		return (
			commonDir !== null &&
			readMainState(commonDir, HOOK_GIT_TIMEOUT_MS) === "unreadable"
		);
	},
});

module.exports = { buildHostPorts };
