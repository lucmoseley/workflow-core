const { gh, ghApiSlurp } = require("./gh");
const { asObject, objectsOrThrow } = require("./json-shape.mts");
const { requiredGroup } = require("./regex-group.mts");

/**
 * @typedef {{ state?: unknown, pull_request?: unknown }} SubIssue
 */

/**
 * @param {{ parent_issue_url?: string | null, repository_url?: string }} iss
 * @returns {number | null}
 */
function localParentOf(iss) {
	const m = /^(.*)\/issues\/(\d+)$/.exec(String(iss.parent_issue_url ?? ""));
	if (!m) return null;
	if (iss.repository_url && m[1] !== iss.repository_url) return null;
	return Number(m[2]);
}

/**
 * @param {number} n
 * @param {string} [repo]
 * @param {import("node:child_process").ExecFileSyncOptions} [opts]
 * @param {import("./gh.js").GhRun} [run]
 * @returns {Record<string, unknown>[]}
 */
const readSubIssues = (n, repo = "{owner}/{repo}", opts = {}, run = gh) =>
	objectsOrThrow(
		ghApiSlurp([`repos/${repo}/issues/${n}/sub_issues`], opts, run),
		`#${n}'s sub-issues`,
	);

/** @param {number} map @param {number} [index] */
const buildArchiveContainerTitle = (map, index = 1) =>
	`Archive${index > 1 ? ` ${index}` : ""}: closed children of #${map}`;

const ARCHIVE_TITLE = /^Archive(?: ([1-9]\d*))?: closed children of #(\d+)$/;

/** @param {unknown} title @param {number} map */
const isArchiveContainerTitle = (title, map) => {
	const m = ARCHIVE_TITLE.exec(String(title ?? ""));
	return (
		!!m && m[1] !== "1" && Number(requiredGroup(m, 2, ARCHIVE_TITLE)) === map
	);
};

/** @param {Record<string, unknown>} k */
const subIssueTotal = (k) => {
	const total = asObject(k.sub_issues_summary)?.total;
	return typeof total === "number" ? total : 0;
};

/** @param {SubIssue} k */
const isOpenChild = (k) => k.state === "open" && !k.pull_request;

module.exports = {
	buildArchiveContainerTitle,
	isArchiveContainerTitle,
	localParentOf,
	readSubIssues,
	isOpenChild,
	subIssueTotal,
};
