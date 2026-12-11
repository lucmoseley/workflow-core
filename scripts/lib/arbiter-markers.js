const path = require("node:path");
const core = require("./arbiter-core.js");
const hookRecord = require("./hook-record.js");
const {
	AFTER_COMMIT_LEDGER_DIR,
	AFTER_COMMIT_LOG_DIR,
	MARKERS_REL,
	markersDir,
	PASS_MARKER_PREFIXES,
	REVIEW_IN_FLIGHT_PREFIX,
	SELF_PLUGIN_PREFIX,
} = require("./marker-root.js");
const {
	PREFIXES: pricedOptionsPrefixes,
} = require("./priced-options-limbs.js");
const { readSessionsResumeExpected } = require("./resume-expected.js");
const { readLinkedWorktrees } = require("./worktree-paths.js");

const MARKER_PREFIXES = [
	REVIEW_IN_FLIGHT_PREFIX,
	...PASS_MARKER_PREFIXES,
	...pricedOptionsPrefixes,
	SELF_PLUGIN_PREFIX,
	// workflow-core#6280
	...require("./swept-marker-prefixes.json"),
];

const BREADCRUMB_PREFIX = ".hook-ran-";

const RULE_LATCH_PREFIX = ".rule-injected-";

// guess, workflow-core#5529
const MARKER_AGE_MS = 24 * 60 * 60 * 1000;

// 22 calls a guard over 5 quiet days measured, lucmoseley/mantahostels#3381
const BREADCRUMB_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * @param {string} f
 * @param {Iterable<string>} live
 */
function liveBreadcrumb(f, live) {
	for (const id of live) if (f.endsWith(`-${id}`)) return true;
	return false;
}

/**
 * @param {string} root
 * @returns {(id: string) => boolean}
 */
function buildResumeExpected(root) {
	try {
		const expected = readSessionsResumeExpected(root);
		return (id) => expected.has(id);
	} catch (e) {
		core.logError("pruneMarkers", e);
		return () => true;
	}
}

function pruneMarkers() {
	const live = core.readLiveOrLog("pruneMarkers");
	if (live === null) return;
	const root = core.repoRoot();
	const isResumeExpected = buildResumeExpected(root);
	const markers = markersDir(root);
	/** @param {string} f */
	const sparedMarker = (f) => {
		const prefix = MARKER_PREFIXES.find((p) => f.startsWith(p));
		if (!prefix) return true;
		const id = f.slice(prefix.length);
		return (
			live.has(id) ||
			(PASS_MARKER_PREFIXES.includes(prefix) && isResumeExpected(id))
		);
	};
	core.sweepAged(markers, MARKER_AGE_MS, sparedMarker);
	core.sweepAged(hookRecord.recordsDir(root), BREADCRUMB_AGE_MS, (f) =>
		f.startsWith(BREADCRUMB_PREFIX) ? liveBreadcrumb(f, live) : true,
	);
	core.sweepAged(markers, MARKER_AGE_MS, (f) =>
		f.startsWith(RULE_LATCH_PREFIX) ? liveBreadcrumb(f, live) : true,
	);
	const { NOTICE_DIR } = require("./after-commit-notice.js");
	for (const dir of [NOTICE_DIR, AFTER_COMMIT_LEDGER_DIR, AFTER_COMMIT_LOG_DIR])
		core.sweepAged(path.join(markers, dir), MARKER_AGE_MS, (f) =>
			live.has(f.split(".")[0] ?? ""),
		);
	const worktrees = readLinkedWorktrees(root);
	if (worktrees === null)
		core.logError("pruneMarkers", new Error("git worktree list failed"));
	for (const wt of worktrees ?? [])
		core.sweepAged(
			path.join(wt, MARKERS_REL),
			MARKER_AGE_MS,
			(f) => !f.startsWith(SELF_PLUGIN_PREFIX) || sparedMarker(f),
		);
}

module.exports = {
	pruneMarkers,
};
