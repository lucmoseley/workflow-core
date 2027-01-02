const { ADOPTER_NAMED_NAME } = require("./lander-job-names.js");
const { ALARM_NAMES } = require("./queue-alarms.js");

const NOT_A_TREE_VERDICT = new Set([
	"bisect",
	"Dependency Graph",
	"issue-card-drift",
	"Named rerun",
	ADOPTER_NAMED_NAME,
	"Warm caches",
	...ALARM_NAMES,
]);

/** @param {{conclusion?: string|null}} r */
const hasVerdict = (r) => Boolean(r.conclusion);

/** @param {{headSha?: string, conclusion?: string|null, workflowName?: string}} r */
const isTreeVerdict = (r) =>
	hasVerdict(r) &&
	Boolean(r.headSha) &&
	!NOT_A_TREE_VERDICT.has(r.workflowName ?? "");

/**
 * @template {{headSha?: string, conclusion?: string|null, workflowName?: string}} R
 * @param {R[]} runs
 * @returns {R[]}
 */
function newestVerdictRuns(runs) {
	const judged = runs.filter(isTreeVerdict);
	const sha = judged[0]?.headSha;
	return judged.filter((r) => r.headSha === sha);
}

module.exports = { isTreeVerdict, newestVerdictRuns };
