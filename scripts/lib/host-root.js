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

/**
 * @param {string} dir
 * @returns {{gitDir: string, commonDir: string} | null}
 */
function readGitDirs(dir) {
	if (isAnyEnvSet(GIT_LOCATORS)) return null;
	return orFallback(() => {
		const dotGit = path.join(dir, ".git");
		if (fs.statSync(dotGit).isDirectory())
			return { gitDir: dotGit, commonDir: dotGit };
		const gitDir = pointedGitDir(dir);
		return gitDir ? { gitDir, commonDir: commonDirOf(gitDir) ?? gitDir } : null;
	}, null);
}

// workflow-core#6014
/**
 * @param {string} dir
 * @returns {string | null}
 */
function readCheckoutFromFiles(dir) {
	const dirs = readGitDirs(dir);
	if (!dirs || dirs.gitDir === dirs.commonDir) return null;
	const { gitDir, commonDir } = dirs;
	return orFallback(() => {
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
const isUnrelocated = (gitDir) =>
	!/\bworktree(config)?[ \t]*(=|$)/im.test(
		fs.readFileSync(path.join(gitDir, "config"), "utf8"),
	);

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

// workflow-core#6515
/**
 * @param {string} cwd
 * @param {string} host
 * @returns {boolean}
 */
function isOwnGitRoot(cwd, host) {
	if (deref(cwd) !== host) return false;
	return orFallback(
		() =>
			hasGitFile(host)
				? isSelfRootedGitFile(host)
				: isSelfRootedGitDir(path.join(host, ".git")),
		false,
	);
}

/**
 * @param {string} cwd
 * @returns {boolean}
 */
function isOutsideAnyRepo(cwd) {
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
const isHostKnownWithoutGit = (cwd, host) =>
	!isAnyEnvSet(GIT_LOCATORS) &&
	(isOwnGitRoot(cwd, host) || isOutsideAnyRepo(cwd));

/**
 * workflow-core#8310
 * @param {string} cwd
 * @param {string} host
 * @returns {string | null}
 */
function treeWithoutGit(cwd, host) {
	if (isHostKnownWithoutGit(cwd, host)) return host;
	if (isAnyEnvSet(GIT_LOCATORS) || !hasGitFile(cwd)) return null;
	return orFallback(() => {
		if (!isSelfRootedGitFile(cwd) || !isOwnGitRoot(host, host)) return null;
		const own = readGitDirs(cwd);
		const hosts = readGitDirs(host);
		if (!own || !hosts) return null;
		const isSameRepo = deref(own.commonDir) === deref(hosts.commonDir);
		return isSameRepo ? deref(cwd) : host;
	}, null);
}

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
		// workflow-core#4234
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
	const known = treeWithoutGit(cwd, host);
	if (known !== null) return keep(known);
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
	readGitDirs,
	resolveCommitHost,
	sessionDir,
	sessionTree,
	worktreeRoot,
};
