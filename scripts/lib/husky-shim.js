const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { dataOrThrow, readText } = require("./file-read.js");
const { execGit } = require("./git.js");
const { isHookShim } = require("./hook-shim.js");

const ADOPTER_HOOKS = ".husky";

const HUSKY_LOOKUP = 's=$(dirname "$(dirname "$0")")/$n';
const OWN_LOOKUP = `t=$(git rev-parse --show-toplevel 2>/dev/null) && [ -f "$t/.husky/$n" ] && s="$t/.husky/$n" || ${HUSKY_LOOKUP}`;

/**
 * @param {string} commonDir
 * @returns {{ hooks: string, shim: string }}
 */
function shimPaths(commonDir) {
	const hooks = path.join(path.dirname(commonDir), ".husky", "_");
	return { hooks, shim: path.join(hooks, "h") };
}

/**
 * @param {string} shim
 * @returns {{ state: "absent" } | { state: "own" | "stock" | "unknown", body: string }}
 */
function readShim(shim) {
	const body = dataOrThrow(readText(shim));
	if (body === null) return { state: "absent" };
	if (body.includes(OWN_LOOKUP)) return { state: "own", body };
	return { state: body.includes(HUSKY_LOOKUP) ? "stock" : "unknown", body };
}

/**
 * @param {string} commonDir
 * @returns {boolean}
 */
function hasHookShim(commonDir) {
	const dir = path.join(path.dirname(commonDir), ADOPTER_HOOKS);
	if (!fs.existsSync(dir)) return false;
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.some(
			(entry) =>
				entry.isFile() &&
				isHookShim(dataOrThrow(readText(path.join(dir, entry.name))) ?? ""),
		);
}

const ANCHORS = "registry-anchors";
const ANCHORS_SECTION = `[merge "${ANCHORS}"]`;
// workflow-core#6743
const ANCHORS_DRIVER = [
	`merge.${ANCHORS}.driver`,
	"node scripts/merge-registry-anchors.js %O %A %B",
];
const ANCHORS_NAME = [
	`merge.${ANCHORS}.name`,
	"guard registry anchors, merged per row (scripts/merge-registry-anchors.js)",
];

/**
 * @param {string} commonDir
 * @param {string[]} setting
 * @param {number} [timeout]
 */
function writeSetting(commonDir, setting, timeout) {
	const config = path.join(commonDir, "config");
	execGit(["config", "--file", config, "--replace-all", ...setting], {
		cwd: commonDir,
		stdio: ["ignore", "pipe", "pipe"],
		timeout,
	});
}

/**
 * @param {string} commonDir
 * @param {{ timeout?: number }} [opts]
 * @returns {ReturnType<typeof readShim>["state"]}
 */
function pinHooks(commonDir, { timeout } = {}) {
	const { hooks, shim } = shimPaths(commonDir);
	const read = readShim(shim);
	if (read.state === "unknown") return read.state;
	if (read.state === "stock")
		// workflow-core#4372
		writeFileAtomic(shim, read.body.replace(HUSKY_LOOKUP, OWN_LOOKUP), {
			mode: (fs.statSync(shim).mode & 0o777) | 0o200,
		});
	for (const setting of [
		["core.hooksPath", hooks],
		ANCHORS_DRIVER,
		ANCHORS_NAME,
	])
		writeSetting(commonDir, setting, timeout);
	return read.state;
}

module.exports = {
	ADOPTER_HOOKS,
	ANCHORS_SECTION,
	HUSKY_LOOKUP,
	hasHookShim,
	pinHooks,
	readShim,
	shimPaths,
	writeSetting,
};
