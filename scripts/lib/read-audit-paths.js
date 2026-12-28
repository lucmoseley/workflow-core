const path = require("node:path");
const { GIT_VALUED } = require("./git-options.js");
const { relativeUnder } = require("./is-under.mts");
const { asObject, stringRecord } = require("./json-shape.mts");

/** @param {string} file */
const isNode = (file) =>
	file === process.execPath || path.basename(file) === "node";

/** @param {string} p */
const toPosix = (p) => p.split(path.sep).join("/");

/**
 * @param {string} root
 * @param {string} abs
 * @returns {string|null}
 */
function repoPath(root, abs) {
	const rel = relativeUnder(root, abs);
	if (rel === null) return null;
	const posix = toPosix(rel || ".");
	return posix.split("/").includes("node_modules") ? null : posix;
}

const EXITED = "wfc_exited";

const PATH_MAX = 4096;

// guess, #4916
const SHOWN_MAX = 200;

/**
 * @param {unknown} envPairs
 * @param {string} name
 * @returns {string|undefined}
 */
function pairValue(envPairs, name) {
	if (!Array.isArray(envPairs)) return;
	const pair = envPairs.find(
		(e) => typeof e === "string" && e.startsWith(`${name}=`),
	);
	return pair === undefined ? undefined : String(pair).slice(name.length + 1);
}

/** @typedef {{env: Record<string, string>, gitAt: number}} Standing */
/**
 * @param {string} text
 * @returns {Standing}
 */
function parseStanding(text) {
	try {
		const standing = asObject(JSON.parse(text));
		const env = asObject(standing?.env);
		if (env === null) throw new Error("no env");
		const gitAt = standing?.gitAt;
		return {
			env: stringRecord(env),
			gitAt: typeof gitAt === "number" && Number.isInteger(gitAt) ? gitAt : 0,
		};
	} catch {
		return { env: {}, gitAt: 0 };
	}
}

const GIT_EVENTS = "GIT_TRACE2_EVENT";

/**
 * @param {readonly unknown[]} words
 * @param {(option: string, at: number) => void} onOption
 * @returns {number}
 */
function stepGitOptions(words, onOption) {
	let at = 0;
	while (at < words.length) {
		const word = String(words[at]);
		if (!word.startsWith("-")) break;
		onOption?.(word, at);
		at += GIT_VALUED.has(word) ? 2 : 1;
	}
	return Math.min(at, words.length);
}

const GIT_READ_NAMES = "GIT_.*|HOME|XDG_CONFIG_HOME";
const GIT_READS = new RegExp(`^(${GIT_READ_NAMES})$`);

module.exports = {
	parseStanding,
	GIT_EVENTS,
	GIT_READ_NAMES,
	GIT_READS,
	EXITED,
	isNode,
	PATH_MAX,
	pairValue,
	repoPath,
	SHOWN_MAX,
	stepGitOptions,
	toPosix,
};
