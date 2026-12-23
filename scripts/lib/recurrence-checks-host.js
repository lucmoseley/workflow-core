/**
 * @param {{ root: string }} env
 * @returns {Pick<import("./recurrence-checks.js").SkillContext, "corpus">}
 */
function buildHostPorts({ root }) {
	return {
		corpus: () =>
			require("./workflow-core-config.js").resolveCorpus({ root, quiet: true }),
	};
}

module.exports = { buildHostPorts };
