const { buildLineRe } = require("./marker-line.js");
const { judgePeriodic } = require("./periodic-due.mts");
const { requiredGroup } = require("./regex-group.mts");

const SWEEP_TITLE = "Heresy sweep due";
// guess, workflow-core#3365
const SWEEP_DAYS = 30;
const FILED_LINE = buildLineRe("Filed", "(?<=\\*\\* )(\\d+) heres(?:y|ies)\\b");

/**
 * @param {(state: "closed" | "open") => import("./periodic-due.mts").DueIssue | null} find
 * @param {number} nowMs
 */
const judgeSweep = (find, nowMs) =>
	judgePeriodic(
		find,
		{ title: SWEEP_TITLE, days: SWEEP_DAYS, neverFiled: null },
		nowMs,
	);

/**
 * @param {number} issue
 * @param {{ body: string }[]} comments
 * @returns {import("./primitives-table.js").Count}
 */
function parseFiledHeresies(issue, comments) {
	for (const { body } of comments.toReversed()) {
		const filed = FILED_LINE.exec(body);
		if (filed) return { count: Number(requiredGroup(filed, 1, FILED_LINE)) };
	}
	return { unknown: `#${issue} has no **Filed:** comment` };
}

module.exports = { SWEEP_TITLE, SWEEP_DAYS, judgeSweep, parseFiledHeresies };
