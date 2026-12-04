const fs = require("node:fs");
const path = require("node:path");
const {
	execGit,
	gitCommonDir,
	gitCommonDirOrThrow,
	revParseWithCommonDirOrThrow,
} = require("./git.js");
const { caught, ignoreFailure, orFallback } = require("./caught.js");
const { deref } = require("./deref.js");
const { checkoutOfCommonDir } = require("./main-checkout.js");

/**
 * @param {string} dir
 * @returns {string}
 */
function stripSlash(dir) {
	return dir.length > 1 && dir.endsWith("/") ? dir.slice(0, -1) : dir;
}

// lucmoseley/mantahostels#1775
let memo = { key: "", value: "" };
let declaredMemo = { key: "", value: "" };
let worktreeMemo = { key: "", value: "" };

/**
 * @param {string} cwd
 * @param {number} [timeoutMs]
 * @returns {string}
 */
function gitTopLevel(cwd, timeoutMs) {
	return deref(
		execGit(["rev-parse", "--show-toplevel"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: timeoutMs,
		}).trim(),
	);
}

/**
 * @param {string} cwd
 * @param {number | undefined} timeoutMs
 * @returns {string}
 */
function readCheckoutFromGit(cwd, timeoutMs) {
	const [top = "", common = ""] = revParseWithCommonDirOrThrow(
		cwd,
		["--show-toplevel"],
		{ timeout: timeoutMs },
	);
	return deref(checkoutOfCommonDir(common) ?? top);
}

const GIT_LOCATORS = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"];

const TREE_MOVING_CONFIG = /worktree|include/i;

/** @param {readonly string[]} names */
const isAnyEnvSet = (names) =>
	names.some((name) => process.env[name] !== undefined);

/**
 * @param {string} dir
 * @returns {string | null}
 */
function pointedGitDir(dir) {
	const pointer = /^gitdir: ([^\r\n]+)[\r\n]*$/.exec(
		fs.readFileSync(path.join(dir, ".git"), "utf8"),
	)?.[1];
	if (!pointer) return null;
	return fs.realpathSync.native(
		path.isAbsolute(pointer) ? pointer : `${dir}/${pointer}`,
	);
}

/**
 * @param {string} gitDir
 * @returns {string | null}
 */
function commonDirOf(gitDir) {
	const common = orFallback(
		() =>
			/^([^\r\n]+)[\r\n]*$/.exec(
				fs.readFileSync(path.join(gitDir, "commondir"), "utf8"),
			)?.[1],
		undefined,
	);
	if (!common) return null;
	return fs.realpathSync.native(
		path.isAbsolute(common) ? common : `${gitDir}/${common}`,
	);
}

// #6014
/**
 * @param {string} dir
 * @returns {string | null}
 */
function readCheckoutFromFiles(dir) {
	if (isAnyEnvSet(GIT_LOCATORS)) return null;
	return orFallback(() => {
		const gitDir = pointedGitDir(dir);
		if (!gitDir) return null;
		const commonDir = commonDirOf(gitDir);
		if (!commonDir) return null;
		if (![gitDir, commonDir].every((d) => fs.existsSync(path.join(d, "HEAD"))))
			return null;
		return deref(checkoutOfCommonDir(commonDir) ?? dir);
	}, null);
}

/**
 * @param {string} dir
 * @returns {boolean}
 */
const hasGitFile = (dir) =>
	orFallback(() => fs.statSync(path.join(dir, ".git")).isFile(), false);

/** @param {string} gitDir */
const isUnrelocated = (gitDir) => {
	const config = fs.readFileSync(path.join(gitDir, "config"), "utf8");
	return (
		!/\bworktree(config)?[ \t]*(=|$)/im.test(config) &&
		!/\[\s*include/i.test(config)
	);
};

/** @returns {boolean} */
function isTreeConfigInjected() {
	const env = process.env;
	if (TREE_MOVING_CONFIG.test(env.GIT_CONFIG_PARAMETERS ?? "")) return true;
	if (env.GIT_CONFIG_COUNT === undefined) return false;
	for (let i = 0; i < Number(env.GIT_CONFIG_COUNT); i++) {
		const key = env[`GIT_CONFIG_KEY_${i}`];
		if (key === undefined || TREE_MOVING_CONFIG.test(key)) return true;
	}
	return false;
}

/**
 * @param {string} dir
 * @returns {boolean}
 */
function isSelfRootedGitFile(dir) {
	const gitDir = pointedGitDir(dir);
	if (!gitDir || !hasAcceptedHead(gitDir)) return false;
	const commonDir = commonDirOf(gitDir) ?? gitDir;
	return (
		!fs.existsSync(path.join(gitDir, "config.worktree")) &&
		isUnrelocated(commonDir)
	);
}

/**
 * @param {string} gitDir
 * @returns {boolean}
 */
function isSelfRootedGitDir(gitDir) {
	if (!hasAcceptedHead(gitDir)) return false;
	if (
		!["objects", "refs"].every((entry) =>
			fs.statSync(path.join(gitDir, entry)).isDirectory(),
		)
	)
		return false;
	return isUnrelocated(gitDir);
}

/** @param {string} gitDir */
const hasAcceptedHead = (gitDir) =>
	/^(ref: refs\/|[0-9a-f]{40,64}\s*$)/.test(
		fs.readFileSync(path.join(gitDir, "HEAD"), "utf8"),
	);

// #6515
/**
 * @param {string} cwd
 * @param {string} host
 * @returns {boolean}
 */
function isOwnGitRoot(cwd, host) {
	if (deref(cwd) !== host) return false;
	if (isAnyEnvSet(GIT_LOCATORS) || isTreeConfigInjected()) return false;
	return orFallback(
		() =>
			hasGitFile(host)
				? isSelfRootedGitFile(host)
				: isSelfRootedGitDir(path.join(host, ".git")),
		false,
	);
}

// #6515
/**
 * @param {string} cwd
 * @returns {boolean}
 */
function isOutsideAnyRepo(cwd) {
	if (isAnyEnvSet(GIT_LOCATORS)) return false;
	return orFallback(() => {
		for (let dir = deref(cwd); ; dir = path.dirname(dir)) {
			if (
				[".git", "HEAD"].some(
					(entry) =>
						fs.lstatSync(path.join(dir, entry), { throwIfNoEntry: false }) !==
						undefined,
				)
			)
				return false;
			if (path.dirname(dir) === dir) return true;
		}
	}, false);
}

/**
 * @param {string} cwd
 * @param {string} host
 * @returns {boolean}
 */
const isHostWithoutGit = (cwd, host) =>
	isOwnGitRoot(cwd, host) || isOutsideAnyRepo(cwd);

/**
 * @param {string} [cwd]
 * @param {{ timeoutMs?: number, onTimeout?: () => void, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {string}
 */
function hostRoot(
	cwd = process.cwd(),
	{ timeoutMs, onTimeout, env = process.env } = {},
) {
	const declared = env.CLAUDE_PROJECT_DIR;
	if (declared)
		return declaredHost(deref(stripSlash(declared)), timeoutMs, onTimeout);
	if (memo.key === cwd) return memo.value;
	let value;
	try {
		value = readCheckoutFromGit(cwd, timeoutMs);
	} catch (e) {
		if (caught(e).code === "ETIMEDOUT") onTimeout?.();
		return deref(cwd);
	}
	memo = { key: cwd, value };
	return value;
}

/** @returns {string} */
function adoptHostRoot() {
	const root = hostRoot();
	if (process.env.CLAUDE_PROJECT_DIR || memo.key === process.cwd())
		process.env.CLAUDE_PROJECT_DIR = root;
	return root;
}

/**
 * @param {string} dir
 * @param {number} [timeoutMs]
 * @param {() => void} [onTimeout]
 * @returns {string}
 */
function declaredHost(dir, timeoutMs, onTimeout) {
	if (declaredMemo.key === dir) return declaredMemo.value;
	const linked = hasGitFile(dir);
	let value = dir;
	if (linked) {
		try {
			value = readCheckoutFromFiles(dir) ?? readCheckoutFromGit(dir, timeoutMs);
		} catch (e) {
			if (caught(e).code === "ETIMEDOUT") onTimeout?.();
			return dir;
		}
	}
	declaredMemo = { key: dir, value };
	return value;
}

/**
 * @param {{ cwd?: unknown }} input
 * @param {string} [fallback]
 * @returns {string}
 */
function sessionDir({ cwd }, fallback = process.cwd()) {
	return typeof cwd === "string" && cwd.startsWith("/") ? cwd : fallback;
}

/**
 * @param {{ cwd?: unknown }} input
 * @returns {string | null}
 */
function sessionTree(input) {
	try {
		return gitTopLevel(sessionDir(input));
	} catch {
		// #4234
		return null;
	}
}

/**
 * @param {string} [cwd]
 * @param {{ host?: string, timeoutMs?: number, onTimeout?: () => void }} [opts]
 * @returns {string}
 */
function worktreeRoot(
	cwd = process.cwd(),
	{ host: given, timeoutMs, onTimeout } = {},
) {
	const key = JSON.stringify([cwd, given, process.env.CLAUDE_PROJECT_DIR]);
	if (worktreeMemo.key === key) return worktreeMemo.value;
	/** @param {string} value */
	const keep = (value) => {
		worktreeMemo = { key, value };
		return value;
	};
	if (!given && !process.env.CLAUDE_PROJECT_DIR) {
		try {
			return keep(gitTopLevel(cwd, timeoutMs));
		} catch (e) {
			if (caught(e).code === "ETIMEDOUT") onTimeout?.();
			return hostRoot(cwd, { timeoutMs });
		}
	}
	const host = given ? deref(stripSlash(given)) : hostRoot(cwd);
	if (isHostWithoutGit(cwd, host)) return keep(host);
	try {
		const bound = { timeout: timeoutMs };
		const [rawTop = "", common = ""] = revParseWithCommonDirOrThrow(
			cwd,
			["--show-toplevel"],
			bound,
		);
		const top = deref(rawTop);
		if (top === host) return keep(host);
		return keep(common === gitCommonDirOrThrow(host, bound) ? top : host);
	} catch (e) {
		if (caught(e).code === "ETIMEDOUT") onTimeout?.();
		return host;
	}
}

/**
 * @param {string} [cwd]
 * @returns {string}
 */
function resolveCommitHost(cwd = process.cwd()) {
	const common = gitCommonDir(cwd);
	if (common === null) return hostRoot(cwd);
	const declared = process.env.CLAUDE_PROJECT_DIR;
	if (declared && gitCommonDir(declared) === common) return hostRoot(cwd);
	try {
		const gitDir = execGit(["rev-parse", "--absolute-git-dir"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const owner = checkoutOfCommonDir(common);
		if (gitDir !== common && owner !== null) return deref(owner);
		return gitTopLevel(cwd);
	} catch (e) {
		const answer = deref(cwd);
		ignoreFailure(() =>
			require("./write-fd.js").writeFd(
				2,
				`host-root: git named no top level for ${answer}, so the commit host falls back to it, and a marker stored under it may be one the commit's hook never reads (${caught(e).message.split("\n")[0]}).\n`,
			),
		);
		return answer;
	}
}

module.exports = {
	adoptHostRoot,
	gitTopLevel,
	hostRoot,
	resolveCommitHost,
	sessionDir,
	sessionTree,
	worktreeRoot,
};
