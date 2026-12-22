const { isTestKindOrCollectedTest } = require("./test-kind.mts");
const { treeOrHost } = require("./tree-or.js");

/**
 * @param {string} file
 * @param {import("./core-contract.js").CoreContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(file, ctx) {
	const rel = treeOrHost(ctx).repoRel(file);
	if (rel === null || !isTestKindOrCollectedTest(rel)) return null;
	return {
		injectRules: ["test-run-cost", "test-time-seam", "test-reads-visible"],
	};
}

module.exports = {
	field: ["file_path", "notebook_path"],
	noun: "write",
	decide,
};
