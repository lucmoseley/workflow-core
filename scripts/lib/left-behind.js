/*
 * Usage:
 *   const { isLeftBehind } = require(path.join(resolveCore(), "scripts/lib/left-behind.js"));
 *   isLeftBehind("scripts/release-plugin.js"); // true
 */
const LEFT_BEHIND_CLASS = /^scripts\/(measure[-_]|bench_|probe-|sample_)/;
const LEFT_BEHIND = new Set([
	"scripts/check-surface-contract.js",
	"scripts/generate-plugin-tree.js",
	"scripts/lib/adopter-trial.mts",
	"scripts/lib/plugin-tree.js",
	"scripts/lib/surface-closure.js",
	"scripts/lib/trial-verdict.mts",
	"scripts/release-contains.js",
	"scripts/release-plugin.js",
	"scripts/rescore-machinery.mts",
	"scripts/idle-maxworkers-bench.sh",
	"scripts/snapshot-memory.sh",
	"scripts/trial-watch.mts",
	"scripts/install-trial-watch.sh",
	"scripts/remove-trial-watch.sh",
	"scripts/lib/trial-watch.mts",
	"scripts/lib/trial-watch-host.mts",
	"scripts/typecheck-mods.js",
	".claude/skills/machinery-rescore",
	".claude/skills/new-repo",
]);
const KEPT = new Set([
	"scripts/measure-turn-band.js",
	"scripts/bench_suite_concurrency.py",
	"scripts/measure-bundle-cost.js",
	"scripts/measure-session-cost.js",
	"scripts/measure-outcome-review.js",
	"scripts/measure-ticket-mix.js",
	"scripts/measure-lapse-check.mts",
	"scripts/measure-repo-gain.mts",
	"scripts/sample_session_memory.py",
]);
/**
 * True where the release build leaves a repo-relative posix path out of the
 * plugin. Test files and skipped directories are not judged here.
 * @param {string} rel
 * @returns {boolean}
 */
const isLeftBehind = (rel) =>
	LEFT_BEHIND.has(rel) || (LEFT_BEHIND_CLASS.test(rel) && !KEPT.has(rel));

module.exports = { isLeftBehind, KEPT, LEFT_BEHIND, LEFT_BEHIND_CLASS };
