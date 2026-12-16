const { orFallback } = require("./caught.js");
const { budgetMs } = require("./hook-deadline.js");
const { resolveKey } = require("./workflow-core-config.js");

/**
 * @param {{ root: string }} env
 * @returns {import("./issue-close.js").ClosePorts}
 */
const buildHostPorts = ({ root }) => ({
	gh: (args, timeoutMs) => require("./gh.js").gh(args, { timeout: timeoutMs }),
	now: Date.now,
	tracker: () => {
		const t = orFallback(() => resolveKey("tracker", { root }), undefined);
		return typeof t === "string" && t ? t : undefined;
	},
	census: (n, since, timeoutMs, tree) =>
		readUnderCeiling("the census reader", budgetMs(timeoutMs), (ceiling) => {
			const { readCensusRefusal } = require("./census-close.js");
			const read = readCensusRefusal(tree, n, { since, ceiling });
			return { refusal: read.refusal, onPass: read.logShadow };
		}),
	landing: (n, comment, timeoutMs, tree) =>
		readUnderCeiling("the landing reader", budgetMs(timeoutMs), (ceiling) => {
			const {
				readUnlandedCommits,
				unlandedRefusal,
			} = require("./unlanded-commits.js");
			const unlanded = readUnlandedCommits(tree, n, comment, { ceiling });
			return {
				refusal:
					unlanded.commits.length > 0 ? unlandedRefusal(n, unlanded) : "",
			};
		}),
});

/**
 * @param {string} label
 * @param {number} ms
 * @param {(ceiling: import("./git-ceiling.js").GitCeiling) => import("./issue-close.js").Refusal} refuse
 * @returns {import("./issue-close.js").RefusalRead}
 */
function readUnderCeiling(label, ms, refuse) {
	const { CeilingPassed, buildGitCeiling } = require("./git-ceiling.js");
	try {
		return refuse(buildGitCeiling({ label, ms }));
	} catch (e) {
		if (e instanceof CeilingPassed) return { outOfBudget: true };
		throw e;
	}
}

module.exports = { buildHostPorts };
