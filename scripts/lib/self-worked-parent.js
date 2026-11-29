const { takesLabel } = require("./takes-label.js");

const MAP_LABEL = "wayfinder:map";
const WAYFINDER = takesLabel("wayfinder");
const SELF_WORKED = [takesLabel("implement"), takesLabel("human")];

// workflow-core#5915
/**
 * @param {string[]} labels
 * @returns {string|null}
 */
function selfWorkedTakes(labels) {
	const own = labels.find((l) => SELF_WORKED.includes(l));
	if (own) return own;
	return labels.includes(WAYFINDER) && !labels.includes(MAP_LABEL)
		? WAYFINDER
		: null;
}

/**
 * @param {number} parent
 * @param {string} takes
 * @param {string} placement
 */
const selfWorkedRefusal = (parent, takes, placement) =>
	`#${parent} is ${takes}, worked on itself: a child makes it a container that pick-next holds back and resolve-ticket cannot close (workflow-core#5915). ${placement} Where #${parent} must wait on the new issue, add a blocking edge with link-blocker.js; where all of #${parent}'s remaining work moves into children, relabel it takes:children first.`;

module.exports = { selfWorkedRefusal, selfWorkedTakes };
