const { takesLabel } = require("./takes-label.js");

const WAYFINDER_PREFIX = "wayfinder:";
const TAKES_WAYFINDER = takesLabel("wayfinder");
const TAKES_IMPLEMENT = takesLabel("implement");

/** @param {string} label */
const isDecisionLabel = (label) =>
	label === TAKES_WAYFINDER || label.startsWith(WAYFINDER_PREFIX);

/**
 * @param {string[]} labels
 * @returns {boolean}
 */
const hasWayfinderType = (labels) =>
	labels.some((l) => l.startsWith(WAYFINDER_PREFIX));

/**
 * workflow-core#7431
 * @param {string[]} labels
 * @returns {boolean}
 */
const isBuild = (labels) => labels.includes(TAKES_IMPLEMENT);

const BUILD_SHAPE = `wayfinder:task with kind:ticket and ${TAKES_IMPLEMENT}`;

/**
 * @param {string[]} labels
 * @returns {boolean}
 */
const isFrontierStep = (labels) => hasWayfinderType(labels) && !isBuild(labels);

/**
 * workflow-core#578, workflow-core#7431
 * @param {string[]} labels
 * @returns {boolean}
 */
const isHandedOff = (labels) =>
	isBuild(labels) ||
	labels.includes("kind:spec") ||
	labels.includes("kind:brief");

/**
 * @param {string[]} labels
 * @returns {string[]}
 */
const decisionMarks = (labels) => labels.filter(isDecisionLabel);

/**
 * @param {string[]} labels
 * @returns {boolean}
 */
const isDecisionTicket = (labels) => labels.some(isDecisionLabel);

module.exports = {
	BUILD_SHAPE,
	decisionMarks,
	hasWayfinderType,
	isBuild,
	isDecisionTicket,
	isFrontierStep,
	isHandedOff,
};
