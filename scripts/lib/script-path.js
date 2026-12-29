const fs = require("node:fs");
const path = require("node:path");
const { trimEndRun } = require("./trim-run.mts");
const { shellQuote } = require("./sh-quote.mts");
const { relativeUnder } = require("./is-under.mts");
const { escapeRe } = require("./regex-group.mts");
const { orFallback } = require("./caught.js");

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
// The session's Bash environment lacks CLAUDE_PLUGIN_ROOT, and a local-directory marketplace points it at the source (https://github.com/anthropics/claude-code/issues/93057)
function coreRoot(env = process.env) {
	return env.WFC_SCRIPT_ROOT || path.resolve(__dirname, "..", "..");
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
function coreIsCheckout(env = process.env) {
	return fs.existsSync(path.join(coreRoot(env), "package.json"));
}

/** @type {Map<string, boolean>} */
const coreRepoAnswers = new Map();

// workflow-core#5581, workflow-core#5584
/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 * @returns {boolean}
 */
function isCoreRepo(env = process.env, cwd = process.cwd()) {
	if (!coreIsCheckout(env)) return false;
	const core = coreRoot(env);
	const key = [core, cwd, env.GIT_DIR ?? ""].join("\0");
	let answer = coreRepoAnswers.get(key);
	if (answer === undefined) {
		answer = orFallback(() => readSharesCoreRepo(core, cwd, env), false);
		coreRepoAnswers.set(key, answer);
	}
	return answer;
}

/**
 * @param {string} core
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @returns {boolean}
 */
function readSharesCoreRepo(core, cwd, env) {
	const { readGitDirCommonDir, readRepoCommonDir } = require("./git-file.js");
	const own = readRepoCommonDir(core);
	if (own?.top !== core || !own.common) return false;
	const here = env.GIT_DIR
		? readGitDirCommonDir(path.resolve(cwd, env.GIT_DIR))
		: readRepoCommonDir(cwd)?.common;
	return !!here && fs.realpathSync(here) === fs.realpathSync(own.common);
}

/**
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function scriptPath(name, env = process.env) {
	return isCoreRepo(env) && !isOnlyInCore(`scripts/${name}`, env)
		? coreScriptPath(name)
		: absoluteScriptPath(name, env);
}

/**
 * workflow-core#7327
 * @param {string} rel
 * @param {NodeJS.ProcessEnv} env
 * @param {string} [cwd]
 * @returns {boolean}
 */
function isOnlyInCore(rel, env, cwd = process.cwd()) {
	const { readRepoCommonDir } = require("./git-file.js");
	const top = orFallback(() => readRepoCommonDir(cwd)?.top, null) ?? cwd;
	return (
		!fs.existsSync(path.join(top, rel)) &&
		fs.existsSync(path.join(coreRoot(env), rel))
	);
}

/**
 * workflow-core#6004
 * @param {string} name
 * @returns {string}
 */
const coreScriptPath = (name) => `scripts/${name}`;

/**
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function docPath(name, env = process.env) {
	return isCoreRepo(env) && !isOnlyInCore(`docs/${name}`, env)
		? `docs/${name}`
		: absoluteCorePath(`docs/${name}`, env);
}

/**
 * workflow-core#7283
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function docCitation(name, env = process.env) {
	const span = `\`docs/${name}\``;
	return isCoreRepo(env) ? span : `workflow-core's ${span}`;
}

/**
 * workflow-core#7288
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 * @returns {string}
 */
function scriptCommand(name, env = process.env, cwd = process.cwd()) {
	return isCoreRepo(env, cwd)
		? `node ${coreScriptPath(name)}`
		: `node scripts/lib/resolve-core.js ${coreScriptPath(name)}`;
}

/**
 * @param {string} rel
 * @returns {string}
 */
function corePath(rel) {
	return (
		relativeUnder(process.cwd(), path.join(coreRoot(), rel)) ??
		absoluteCorePath(rel)
	);
}

/**
 * @param {string} rel
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function absoluteCorePath(rel, env = process.env) {
	return shellQuote(`${coreRoot(env)}/${rel}`);
}

/**
 * @param {string} name
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
function absoluteScriptPath(name, env) {
	return absoluteCorePath(`scripts/${name}`, env);
}

/**
 * @param {string} text
 * @param {string} host
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function expandPastePaths(text, host, env = process.env) {
	return text.replace(/\{(?:host-root|script:([\w./-]+))\}/g, (_, name) =>
		name === undefined ? shellQuote(host) : absoluteScriptPath(name, env),
	);
}

const CORE_DIRS = ["scripts", "docs"];
const CORE_DIR_ALT = CORE_DIRS.map(escapeRe).join("|");

const CORE_PATH = new RegExp(
	`(?<![\\w./$}-])(?:\\./)?(${CORE_DIR_ALT})/([\\w*.-][\\w*./-]*)`,
	"g",
);

/* workflow-core#6028 */
const RUNNER_PREFIX = /resolve-core\.js[ \t]+$/;

/** @type {Set<string> | null} */
let hostOwned = null;

/** @returns {Set<string>} */
function readHostOwnedPaths() {
	hostOwned ??= new Set(
		fs
			.readFileSync(path.join(__dirname, "host-owned-paths.txt"), "utf8")
			.split("\n")
			.filter(Boolean),
	);
	return hostOwned;
}

/** @type {Set<string> | null} */
let listedCore = null;

/**
 * @template T
 * @param {Set<string> | null} listing
 * @param {() => T} read
 * @returns {T}
 */
function withCoreListing(listing, read) {
	const before = listedCore;
	listedCore = listing;
	try {
		return read();
	} finally {
		listedCore = before;
	}
}

/**
 * @param {string} text
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function resolveScriptPaths(text, env = process.env) {
	const core = isCoreRepo(env);
	return text.replace(CORE_PATH, (whole, dir, rest, at) => {
		const name = trimEndRun(rest, ".");
		const file = `${coreRoot(env)}/${dir}/${name}`;
		if (
			!name ||
			(core && !isOnlyInCore(`${dir}/${name}`, env)) ||
			RUNNER_PREFIX.test(text.slice(0, at)) ||
			readHostOwnedPaths().has(`${dir}/${name}`) ||
			!(listedCore
				? listedCore.has(
						trimEndRun(path.posix.normalize(`${dir}/${name}`), "/"),
					)
				: fs.existsSync(file))
		)
			return whole;
		return shellQuote(file) + rest.slice(name.length);
	});
}

// workflow-core#7474
const FOLDED_DIR = String.raw`(?:scripts|docs|hooks|\.claude(?!/worktrees/))/`;
const RUNNER = String.raw`(?:node|bash|sh)(?:[ \t]+-[\w=.-]+)*[ \t]+`;

/**
 * @param {string} text
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 * @returns {string}
 */
function foldPostedText(text, env = process.env, cwd = process.cwd()) {
	const { foldHomeText } = require("./home-path.js");
	const core = escapeRe(trimEndRun(coreRoot(env), "/"));
	const adopter = !isCoreRepo(env, cwd);
	const coreWord = new RegExp(
		`(?<![\\w./-])(${RUNNER})?(?:'${core}/(${FOLDED_DIR}[^']*)'|${core}/(${FOLDED_DIR}[^\\s'\`),;:]*))`,
		"g",
	);
	const folded = text.replace(coreWord, (whole, runner, quoted, bare) => {
		const word = quoted ?? bare;
		const rel = trimEndRun(word, ".");
		const tail = word.slice(rel.length);
		const spelt = quoted === undefined ? rel : shellQuote(rel);
		if (!adopter) return `${runner ?? ""}${spelt}${tail}`;
		if (runner === undefined) return `workflow-core's ${spelt}${tail}`;
		if (/^node[ \t]+$/.test(runner))
			return `node scripts/lib/resolve-core.js ${spelt}${tail}`;
		return whole;
	});
	return foldHomeText(folded);
}

module.exports = {
	absoluteScriptPath,
	coreRoot,
	coreIsCheckout,
	isCoreRepo,
	readSharesCoreRepo,
	scriptPath,
	coreScriptPath,
	docPath,
	docCitation,
	scriptCommand,
	foldPostedText,
	corePath,
	expandPastePaths,
	resolveScriptPaths,
	withCoreListing,
	CORE_DIRS,
};
