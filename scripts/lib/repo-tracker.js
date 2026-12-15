const { caught } = require("./caught.js");
const { gh } = require("./gh.js");
const { ORIGIN_LABELS, originLabel } = require("./issue-origin.js");
const { readConfig, resolveKey } = require("./workflow-core-config.js");

/** @param {string} root @returns {{tracker: string|null, fault: string|null}} */
function readTracker(root) {
	try {
		const fault = readConfig({ root, quiet: true }).faults[0];
		if (fault) return { tracker: null, fault: fault.text };
		const tracker = resolveKey("tracker", { root });
		return typeof tracker === "string" && tracker
			? { tracker, fault: null }
			: { tracker: null, fault: "no tracker resolves" };
	} catch (e) {
		return { tracker: null, fault: caught(e).message };
	}
}

/**
 * @param {typeof import("./issue-origin.js").ORIGINS[number]} origin
 * @param {string} repo
 */
function ensureOriginLabel(origin, repo) {
	const label = ORIGIN_LABELS.find((l) => l.name === originLabel(origin));
	if (!label) throw new Error(`${origin} is not in the origin label plan`);
	gh([
		"label",
		"create",
		label.name,
		"--repo",
		repo,
		"--color",
		label.color,
		"--description",
		label.description,
		"--force",
	]);
}

module.exports = { ensureOriginLabel, readTracker };
