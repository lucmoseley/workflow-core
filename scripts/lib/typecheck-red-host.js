const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { markersDir } = require("./marker-root.js");
const { repoRoot } = require("./test-pass-marker.js");

const PREFIX = ".typecheck-red-";
// workflow-core#3824 guess
const OUTPUT_CAP = 2000;

/**
 * @param {string} root
 * @param {string} sid
 * @returns {string|null}
 */
function recordPath(root, sid) {
	const canonical = repoRoot(root);
	return canonical ? path.join(markersDir(canonical), `${PREFIX}${sid}`) : null;
}

/**
 * @param {string} root
 * @param {string} sid
 * @param {{ command: string, output: string }} attempt
 */
function recordRed(root, sid, { command, output }) {
	const file = recordPath(root, sid);
	if (!file) throw new Error("git names no canonical checkout");
	writeFileAtomic(
		file,
		JSON.stringify({
			at: new Date().toISOString(),
			command,
			output: output.slice(0, OUTPUT_CAP),
			cut: output.length > OUTPUT_CAP,
		}),
	);
}

/**
 * @param {unknown} value
 * @returns {value is import("./typecheck-red.js").RedTry}
 */
function isRedTry(value) {
	const red = asObject(value);
	return (
		typeof red?.at === "string" &&
		typeof red.command === "string" &&
		typeof red.output === "string" &&
		typeof red.cut === "boolean"
	);
}

/**
 * @param {string} root
 * @param {string} sid
 * @param {(what: string) => void} log
 * @returns {import("./typecheck-red.js").RedTry | null}
 */
function takeRed(root, sid, log) {
	const file = recordPath(root, sid);
	if (!file) return null;
	const taken = `${file}.${process.pid}`;
	try {
		fs.renameSync(file, taken);
		/** @type {unknown} */
		const red = JSON.parse(fs.readFileSync(taken, "utf8"));
		if (!isRedTry(red)) throw new Error(`${taken} is not a RED record`);
		return red;
	} catch (e) {
		if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
			log(`a RED record went unread: ${caught(e).message}`);
		return null;
	} finally {
		fs.rmSync(taken, { force: true });
	}
}

/**
 * @param {import("./core-contract.js").HostEnv} env
 */
function buildHostPorts({ root, log }) {
	return { takeRed: (/** @type {string} */ sid) => takeRed(root, sid, log) };
}

module.exports = { buildHostPorts, recordRed, takeRed };
