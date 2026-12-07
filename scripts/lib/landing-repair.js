const { originLabel } = require("./issue-origin.js");
const { URGENT_LABEL } = require("./urgent-label.js");

const LANDER_CODE =
	/^scripts\/(?:queue-lander|lib\/queue-lander[^/]*|lib\/lander-[^/]*)\.(?:js|mts)$/;

/** @param {string} file */
const isLanderCode = (file) => LANDER_CODE.test(file);

/** @param {string} file */
const isLanderFile = (file) =>
	isLanderCode(file) ||
	[".js", ".mts"].some((ext) => isLanderCode(file.replace(/\.test\.ts$/, ext)));

const LANDER_ALARM_LABELS = [originLabel("lander-script"), URGENT_LABEL];

/**
 * @param {{labels: string[], writeSet?: string[]}} row
 */
const isLandingRepair = ({ labels, writeSet = [] }) =>
	LANDER_ALARM_LABELS.every((l) => labels.includes(l)) ||
	(writeSet.length > 0 && writeSet.every(isLanderFile));

module.exports = { isLanderCode, isLandingRepair };
