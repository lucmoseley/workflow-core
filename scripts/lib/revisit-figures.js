const { gateRunLogPath, readGateRunsAt } = require("./gate-seat.js");
const { percentile } = require("./queue-log.js");

const DAY_MS = 24 * 60 * 60 * 1000;
// guess, #7428
const WINDOW_DAYS = 7;
// guess, #7428
const MIN_RUNS = 5;

/** @typedef {{ value: number, basis: string }} FigureReading */
/**
 * @typedef {object} RevisitFigure
 * @property {string} means
 * @property {(root: string, now: number) => FigureReading | null} read
 */

/** @type {Record<string, RevisitFigure>} */
const FIGURES = {
	"gate-run-median-s": {
		means: `the median commit-gate suite run, in seconds, over the last ${WINDOW_DAYS} days`,
		read(root, now) {
			const runs = readGateRunsAt(gateRunLogPath(root));
			if (runs === null) return null;
			const since = now - WINDOW_DAYS * DAY_MS;
			const secs = runs
				.filter(
					(r) =>
						(r.outcome === "pass" || r.outcome === "red") &&
						Date.parse(r.at) >= since,
				)
				.map((r) => r.runS);
			const median = percentile(secs, 50);
			if (secs.length < MIN_RUNS || median === null) return null;
			return {
				value: median,
				basis: `${secs.length} gate runs in the last ${WINDOW_DAYS} days`,
			};
		},
	},
};

/** @param {string} name */
const isRevisitFigure = (name) => Object.hasOwn(FIGURES, name);

/**
 * @param {string} name
 * @param {string} root
 * @param {number} [now]
 * @returns {FigureReading | null}
 */
function readFigure(name, root, now = Date.now()) {
	const figure = isRevisitFigure(name) ? FIGURES[name] : undefined;
	return figure ? figure.read(root, now) : null;
}

module.exports = { FIGURES, isRevisitFigure, readFigure };
