const { isActionable } = require("./refill-block-core.js");
const { sessionIdsOf } = require("./refill-breaker.js");
const { buildBudgetNotice } = require("./refill-budget.js");
const { readState } = require("./refill-state.js");
const { readThroughput } = require("./throughput-reads.js");

/**
 * @param {string|null} session
 * @param {(line: string) => void} log
 * @returns {string|null}
 */
function readBudgetNotice(session, log) {
	if (session === null) return null;
	const launch = readState(log).launches.find(
		(l) => isActionable(l) && sessionIdsOf(l).has(session),
	);
	if (launch === undefined) return null;
	return buildBudgetNotice(
		launch,
		readThroughput({
			roots: [launch.root],
			launches: [launch],
			lookbackOf: () => launch.launchedAt,
			now: Date.now(),
		}),
	);
}

module.exports = { readBudgetNotice };
