const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { markersDir } = require("./marker-root.js");
const { repoRoot } = require("./test-pass-marker.js");

const PREFIX = ".typecheck-red-";
const NOTICE_DIR = "after-commit";
// #3824 guess
const OUTPUT_CAP = 2000;
// guess, #6226
const NOTICE_CAP = 8000;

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
 * @param {string} root
 * @returns {string|null}
 */
function noticeDir(root) {
	const canonical = repoRoot(root);
	return canonical ? path.join(markersDir(canonical), NOTICE_DIR) : null;
}

let written = 0;

/**
 * @param {string} root
 * @param {string} sid
 * @param {string} text
 */
function recordNotice(root, sid, text) {
	const dir = noticeDir(root);
	if (!dir) throw new Error("git names no canonical checkout");
	const at = String(Date.now()).padStart(15, "0");
	written += 1;
	writeFileAtomic(
		path.join(dir, `${sid}.${at}-${process.pid}-${written}`),
		text.length > NOTICE_CAP
			? `${text.slice(0, NOTICE_CAP)}\n… cut here at ${NOTICE_CAP} characters.`
			: text,
		{ mkdir: true },
	);
}

/**
 * @param {string} root
 * @param {string} sid
 * @param {(what: string) => void} log
 * @returns {string[]}
 */
function takeNotices(root, sid, log) {
	const dir = noticeDir(root);
	if (!dir) return [];
	/** @type {string[]} */
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch (e) {
		if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
			log(`the after-commit notices went unread: ${caught(e).message}`);
		return [];
	}
	/** @type {string[]} */
	const notices = [];
	for (const name of names.filter((n) => n.startsWith(`${sid}.`)).sort()) {
		const file = path.join(dir, name);
		const taken = `${file}.taken-${process.pid}`;
		try {
			fs.renameSync(file, taken);
			notices.push(fs.readFileSync(taken, "utf8"));
		} catch (e) {
			if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
				log(`an after-commit notice went unread: ${caught(e).message}`);
		} finally {
			fs.rmSync(taken, { force: true });
		}
	}
	return notices;
}

/**
 * @param {unknown} value
 * @returns {value is import("./after-commit-notice.js").RedTry}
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
 * @returns {import("./after-commit-notice.js").RedTry | null}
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
 * @param {string} commit
 * @param {string[]} unrun
 * @param {string} why
 * @returns {string}
 */
const didNotRun = (commit, unrun, why) =>
	`The after-commit run for ${commit.slice(0, 9)} did not finish, so its silence is no clean result: ${unrun.length > 0 ? unrun.join(", ") : "its unfinished steps"} did not run — ${why}.`;

/**
 * @param {import("./core-contract.js").HostEnv} env
 */
function buildHostPorts({ root, log }) {
	return {
		takeRed: (/** @type {string} */ sid) => takeRed(root, sid, log),
		takeNotices: (/** @type {string} */ sid) => takeNotices(root, sid, log),
	};
}

module.exports = {
	NOTICE_DIR,
	buildHostPorts,
	didNotRun,
	recordNotice,
	recordRed,
	takeNotices,
	takeRed,
};
