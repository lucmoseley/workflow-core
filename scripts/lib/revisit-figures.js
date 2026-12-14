const {
	GATE_PEAK_RUNS,
	SHORT_GATE_MAX_S,
	gateRepoName,
	gateRunLogPath,
	longestRecentGateRunS,
	readGateRunsAt,
} = require("./gate-seat.js");

/**
 * @typedef {{ state: "unknown" }
 *   | { state: "unread", why: string }
 *   | { state: "thin" }
 *   | { state: "read", value: number, means: string }} FigureReading
 */

/** @type {Record<string, (root: string) => FigureReading>} */
const FIGURES = {
	"gate-run-recent-max-s": (root) => {
		const file = gateRunLogPath(root);
		const runs = readGateRunsAt(file);
		if (runs === null)
			return {
				state: "unread",
				why: `${file ?? "the gate-run log"} cannot be read`,
			};
		const value = longestRecentGateRunS(runs, gateRepoName(root));
		return value === null
			? { state: "thin" }
			: {
					state: "read",
					value,
					means: `the longest of the live gate command's last ${GATE_PEAK_RUNS} passed or red gate runs, in seconds; over ${SHORT_GATE_MAX_S}, the short-gate pass (workflow-core#5450) is lost`,
				};
	},
};

const REVISIT_FIGURE_NAMES = Object.keys(FIGURES);

/**
 * @param {string} name
 * @param {string} root
 * @returns {FigureReading}
 */
function readFigure(name, root) {
	const read = Object.hasOwn(FIGURES, name) ? FIGURES[name] : undefined;
	return read ? read(root) : { state: "unknown" };
}

module.exports = { REVISIT_FIGURE_NAMES, readFigure };
