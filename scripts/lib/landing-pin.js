const path = require("node:path");
const { caught } = require("./caught.js");
const { compareVersions, parseTag } = require("./compare-versions.js");
const { readText } = require("./file-read.js");
const { readPin } = require("./plugin-state.js");
const { asObject } = require("./json-shape.mts");

const ALWAYS_ON = "v3.0.0";

const ALWAYS_ON_PARTS = (() => {
	const parts = parseTag(ALWAYS_ON);
	if (parts === null) throw new Error(`ALWAYS_ON ${ALWAYS_ON} names no x.y.z`);
	return parts;
})();

/**
 * @param {string} root
 * @returns {boolean|{unread: string}}
 */
function declaresLanding(root) {
	const file = path.join(root, ".claude", "workflow-core.json");
	const read = readText(file);
	if (read.state === "absent") return false;
	if (read.state === "unreadable")
		return { unread: `${file} would not read (${read.message})` };
	try {
		const modules = asObject(JSON.parse(read.data))?.modules;
		return Array.isArray(modules) && modules.includes("landing");
	} catch (err) {
		return { unread: `${file} would not parse (${caught(err).message})` };
	}
}

/**
 * @param {string} root
 * @returns {string|null}
 */
function readLandingOffWhy(root) {
	const ref = readPin(root, "workflow-core").pin?.ref;
	const parts = ref ? parseTag(ref) : null;
	if (parts === null || compareVersions(parts, ALWAYS_ON_PARTS) >= 0)
		return null;
	const landing = declaresLanding(root);
	if (typeof landing === "object")
		return `pinned to workflow-core ${ref}, before ${ALWAYS_ON}, and ${landing.unread}, so whether it runs \`landing\` off is unknown`;
	if (landing) return null;
	return `pinned to workflow-core ${ref} with \`landing\` off, so its sessions share one unguarded tree — move its pin to ${ALWAYS_ON} or later`;
}

module.exports = { readLandingOffWhy };
