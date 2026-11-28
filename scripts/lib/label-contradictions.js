const { takesLabel } = require("./takes-label.js");

/**
 * @typedef {{ openSteps: number }} Steps
 * @typedef {{ has: string, takes: string, when?: (s: Steps) => boolean,
 *   why: string }} Contradiction
 */

/** @type {Contradiction[]} */
const CONTRADICTIONS = [
	{
		has: "kind:spec",
		takes: takesLabel("implement"),
		why: "a spec is a parent document, not a unit of work",
	},
	{
		has: "kind:spec",
		takes: takesLabel("to-spec"),
		why: "it is already a spec",
	},
	{
		has: "wayfinder:map",
		takes: takesLabel("children"),
		when: (s) => s.openSteps > 0,
		why: "/wayfinder works the map itself while any open child carries a wayfinder:<type>",
	},
	{
		has: "manual-finding",
		takes: takesLabel("human"),
		why: "a full manual-sync run discharges it, inside Claude Code",
	},
];

/** @type {Steps} */
const NEW_ISSUE = { openSteps: 0 };

/**
 * @param {string[]} labels
 * @returns {Contradiction[]}
 */
const pairsIn = (labels) =>
	CONTRADICTIONS.filter(
		(c) => labels.includes(c.has) && labels.includes(c.takes),
	);

/**
 * @param {string[]} labels
 * @param {Steps} steps
 * @returns {Contradiction[]}
 */
const contradictionsIn = (labels, steps) =>
	pairsIn(labels).filter((c) => !c.when || c.when(steps));

/**
 * @param {string[]} labels
 * @returns {boolean}
 */
const hasPairLabel = (labels) =>
	CONTRADICTIONS.some(
		(c) => labels.includes(c.has) || labels.includes(c.takes),
	);

const PAIR_FIX = "change whichever of the two is wrong";

/** @param {Contradiction} c */
const describePair = (c) => `${c.takes} on a ${c.has} — ${c.why}`;

module.exports = {
	NEW_ISSUE,
	PAIR_FIX,
	contradictionsIn,
	describePair,
	pairsIn,
	hasPairLabel,
};
