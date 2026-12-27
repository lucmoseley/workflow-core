const { execFile, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const { promisify } = require("node:util");

const { caught, orFallback } = require("./caught.js");
const { CHILD_MAX_BUFFER } = require("./child-buffer.mts");
const { withoutLateEpipe } = require("./child-failure.js");
const { consultMemo, dropKeptReads } = require("./git-read-memo.js");
const { spawnTimeout } = require("./hook-deadline.js");

const pExecFile = promisify(execFile);

/**
 * @param {import("node:child_process").SpawnSyncReturns<string | Buffer>} r
 * @param {readonly string[]} argv
 * @returns {string | Buffer}
 */
function stdoutOrThrow(r, argv) {
	if (r.error) throw Object.assign(new Error(r.error.message), r.error, r);
	if (r.status !== 0) {
		const said = r.stderr?.length ? `\n${r.stderr.toString()}` : "";
		throw Object.assign(
			new Error(`Command failed: ${argv.join(" ")}${said}`),
			r,
		);
	}
	return r.stdout;
}

/**
 * @param {import("node:child_process").SpawnSyncReturns<string | Buffer>} r
 * @param {readonly string[]} argv
 * @param {import("node:child_process").ExecFileSyncOptions} opts
 * @returns {string | Buffer}
 */
function echoedStdoutOrThrow(r, argv, opts) {
	if (opts.stdio === undefined && r.stderr?.length)
		require("./write-fd.js").writeFd(2, r.stderr.toString());
	return stdoutOrThrow(r, argv);
}

const GIT_REDIRECTS = ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE"];

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
function scrubbedGitEnv(env) {
	const out = { ...env };
	for (const key of GIT_REDIRECTS) delete out[key];
	return out;
}

const gitBinary = () => process.env.WFC_GIT || "git";

const OWN_TREE_OVERRIDES = new Set(["--git-dir", "--work-tree"]);

/**
 * @param {readonly string[]} args
 * @param {string} cwd
 * @returns {{ sub: string | undefined, dir: string, overridden: boolean }}
 */
function parseGitTarget(args, cwd) {
	const { GIT_VALUED } = require("./git-options.js");
	let dir = cwd;
	let overridden = false;
	let i = 0;
	for (let arg = args[i]; arg?.startsWith("-"); arg = args[i]) {
		const eq = arg.indexOf("=");
		if (OWN_TREE_OVERRIDES.has(eq === -1 ? arg : arg.slice(0, eq)))
			overridden = true;
		if (!GIT_VALUED.has(arg)) {
			i += 1;
			continue;
		}
		const value = args[i + 1];
		if (value === undefined) break;
		if (arg === "-C") dir = path.resolve(dir, value);
		i += 2;
	}
	return { sub: args[i], dir, overridden };
}

/**
 * @param {string} dir
 * @param {string | undefined} named
 * @returns {string | null}
 */
function readTreeGitDir(dir, named) {
	const { readWorkTreeGitDir } = require("./git-file.js");
	return orFallback(() => {
		const gitDir = named ? path.resolve(dir, named) : readWorkTreeGitDir(dir);
		return gitDir && fs.realpathSync(gitDir);
	}, null);
}

/**
 * @param {readonly string[]} args
 * @param {{ cwd?: string | URL }} opts
 */
function isAnotherTreeTarget(args, opts) {
	const here = process.cwd();
	const cwd = opts.cwd instanceof URL ? fileURLToPath(opts.cwd) : opts.cwd;
	const target = parseGitTarget(args, path.resolve(here, cwd ?? "."));
	if (target.overridden || target.sub === "worktree") return true;
	if (target.dir === here) return false;
	const own = readTreeGitDir(here, process.env.GIT_DIR);
	return own === null || own !== readTreeGitDir(target.dir, undefined);
}

// workflow-core#5933
/**
 * @param {readonly string[]} args
 * @param {{ cwd?: string | URL, env?: NodeJS.ProcessEnv }} opts
 * @returns {NodeJS.ProcessEnv | undefined}
 */
function buildTargetEnv(args, opts) {
	const env = opts.env ?? process.env;
	const inherited = GIT_REDIRECTS.filter(
		(k) => env[k] !== undefined && env[k] === process.env[k],
	);
	if (inherited.length === 0 || !isAnotherTreeTarget(args, opts)) return;
	const out = { ...env };
	for (const key of inherited) delete out[key];
	return out;
}

/**
 * @template {object} T
 * @param {T} opts
 * @param {readonly string[]} args
 * @returns {T & {maxBuffer: number, timeout?: number, env?: NodeJS.ProcessEnv}}
 */
const gitSpawnOptions = (opts, args) => {
	const timeout = spawnTimeout(
		/** @type {{ timeout?: number }} */ (opts).timeout,
	);
	const env = buildTargetEnv(args, opts);
	return /** @type {T & {maxBuffer: number, timeout?: number, env?: NodeJS.ProcessEnv}} */ ({
		maxBuffer: CHILD_MAX_BUFFER,
		// workflow-core#7682
		...(timeout ? { killSignal: "SIGKILL" } : {}),
		...opts,
		...(timeout ? { timeout } : {}),
		...(env ? { env } : {}),
	});
};

/**
 * @overload
 * @param {readonly string[]} args
 * @param {import("node:child_process").ExecFileSyncOptionsWithStringEncoding} opts
 * @returns {string}
 */
/**
 * @overload
 * @param {readonly string[]} args
 * @param {import("node:child_process").ExecFileSyncOptionsWithBufferEncoding} [opts]
 * @returns {Buffer}
 */
/**
 * @overload
 * @param {readonly string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions} [opts]
 * @returns {string | Buffer}
 */
/**
 * @param {readonly string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions} [opts]
 * @returns {string | Buffer}
 */
function execGit(args, opts = {}) {
	return echoedStdoutOrThrow(
		spawnGitSync(args, opts),
		[gitBinary(), ...args],
		opts,
	);
}

/**
 * @param {readonly string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} opts
 */
const consultGitMemo = (args, opts) =>
	consultMemo(
		args,
		opts,
		(a, o) =>
			/** @type {import("node:child_process").SpawnSyncReturns<Buffer>} */ (
				spawnSync(gitBinary(), a, o)
			),
	);

/**
 * @param {string} file
 * @param {readonly string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions} opts
 * @returns {string | Buffer}
 */
function execProgram(file, args, opts) {
	if (file === gitBinary()) return execGit(args, opts);
	dropKeptReads();
	return echoedStdoutOrThrow(
		withoutLateEpipe(
			spawnSync(file, args, { maxBuffer: CHILD_MAX_BUFFER, ...opts }),
		),
		[file, ...args],
		opts,
	);
}

/**
 * @param {readonly string[]} args
 * @param {Omit<import("node:child_process").ExecFileSyncOptions, "encoding">} opts
 * @returns {{ out: string | null, timedOut: boolean }}
 */
function gitAnswer(args, opts) {
	try {
		const out = execGit(args, {
			stdio: ["ignore", "pipe", "ignore"],
			...opts,
			encoding: "utf8",
		});
		return { out, timedOut: false };
	} catch (e) {
		return {
			out: null,
			timedOut: caught(e).code === "ETIMEDOUT",
		};
	}
}

/**
 * @param {readonly string[]} args
 * @param {Omit<import("node:child_process").ExecFileSyncOptions, "encoding">} [opts]
 * @returns {string | null}
 */
function gitOrNull(args, opts = {}) {
	return gitAnswer(args, opts).out;
}

const COMMON_DIR_ARGS = [
	"rev-parse",
	"--path-format=absolute",
	"--git-common-dir",
];
const BOTH_DIRS_ARGS = [
	"rev-parse",
	"--path-format=absolute",
	"--git-dir",
	"--git-common-dir",
];

/**
 * @param {string} cwd
 * @param {Omit<import("node:child_process").ExecFileSyncOptions, "encoding" | "cwd">} [opts]
 * @returns {string}
 */
function gitCommonDirOrThrow(cwd, opts = {}) {
	return execGit(COMMON_DIR_ARGS, {
		stdio: ["ignore", "pipe", "pipe"],
		...opts,
		cwd,
		encoding: "utf8",
	}).trim();
}

/**
 * @param {string} cwd
 * @param {Omit<import("node:child_process").ExecFileSyncOptions, "encoding" | "cwd">} [opts]
 * @returns {string | null}
 */
function gitCommonDir(cwd, opts = {}) {
	return gitOrNull(COMMON_DIR_ARGS, { ...opts, cwd })?.trim() || null;
}

/**
 * @param {string} [cwd]
 * @returns {string|null}
 */
function repoRoot(cwd = process.cwd()) {
	const common = gitCommonDir(cwd);
	return common === null ? null : path.dirname(common);
}

/**
 * @param {string} cwd
 * @returns {{ gitDir: string, common: string } | null}
 */
function gitDirs(cwd) {
	return parseGitDirs(gitOrNull(BOTH_DIRS_ARGS, { cwd }));
}

/**
 * @param {string | null} out
 * @returns {{ gitDir: string, common: string } | null}
 */
function parseGitDirs(out) {
	const [gitDir, common] = (out ?? "").trim().split("\n");
	return gitDir && common ? { gitDir, common } : null;
}

/**
 * @param {string} cwd
 * @param {readonly string[]} flags
 * @param {Omit<import("node:child_process").ExecFileSyncOptions, "encoding" | "cwd">} opts
 * @returns {string[]}
 */
function revParseWithCommonDirOrThrow(cwd, flags, opts) {
	return execGit(
		["rev-parse", "--path-format=absolute", ...flags, "--git-common-dir"],
		{
			stdio: ["ignore", "pipe", "ignore"],
			...opts,
			cwd,
			encoding: "utf8",
		},
	)
		.trim()
		.split("\n");
}

/**
 * @overload
 * @param {readonly string[]} args
 * @param {import("node:child_process").SpawnSyncOptionsWithStringEncoding} opts
 * @returns {import("node:child_process").SpawnSyncReturns<string>}
 */
/**
 * @overload
 * @param {readonly string[]} args
 * @param {import("node:child_process").SpawnSyncOptionsWithBufferEncoding} [opts]
 * @returns {import("node:child_process").SpawnSyncReturns<Buffer>}
 */
/**
 * @overload
 * @param {readonly string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} [opts]
 * @returns {import("node:child_process").SpawnSyncReturns<string | Buffer>}
 */
/**
 * @param {readonly string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} [opts]
 * @returns {import("node:child_process").SpawnSyncReturns<string | Buffer>}
 */
function spawnGitSync(args, opts = {}) {
	const full = gitSpawnOptions(opts, args);
	return withoutLateEpipe(
		consultGitMemo(args, full) ?? spawnSync(gitBinary(), args, full),
	);
}

// guess, workflow-core#3248
const HOOK_GIT_TIMEOUT_MS = 3000;

// guess, workflow-core#2196
const GIT_TIMEOUT_MS = 30_000;
// guess, workflow-core#2607
const SHORT_SHA = 9;
// git's default abbreviation (core.abbrev auto, from 7) to a full SHA-256 name (64; SHA-1's 40)
// https://git-scm.com/docs/git-config#Documentation/git-config.txt-coreabbrev
const SHA_SHAPE = "[0-9a-f]{7,64}";
const SHA_RE = new RegExp(`^${SHA_SHAPE}$`, "i");
// guess: a sha in a report line, unique where 9 may not be, workflow-core#892
const WIDE_SHA = 12;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * @typedef {{ ok: true, out: string } | { ok: false, why: string, isUnrun?: true }} GitRead
 * @typedef {(args: string[], noMatch: number[]) => GitRead} GitReader
 */

/**
 * @param {string[]} args
 * @param {number[]} noMatch
 * @param {string} [cwd]
 * @returns {GitRead}
 */
function gitOutcome(args, noMatch, cwd, timeout = GIT_TIMEOUT_MS) {
	const r = spawnGitSync(args, {
		cwd,
		encoding: "utf8",
		timeout,
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (r.error) return { ok: false, why: r.error.message, isUnrun: true };
	if (r.status === 0) return { ok: true, out: String(r.stdout) };
	if (r.status !== null && noMatch.includes(r.status))
		return { ok: true, out: "" };
	const why =
		String(r.stderr || r.stdout || "")
			.trim()
			.replace(/\s+/g, (run) => (run.includes("\n") ? "; " : run)) ||
		`git exited ${r.status}`;
	return { ok: false, why };
}

/**
 * @typedef {{ tree: string, conflicted: string[], error: null } | { tree: null, conflicted: null, error: string }} MergeTree
 */

/**
 * @param {string} root
 * @param {string} ours
 * @param {string} theirs
 * @param {number} [timeout]
 * @returns {MergeTree}
 */
function writeMergeTree(root, ours, theirs, timeout = GIT_TIMEOUT_MS) {
	const r = spawnGitSync(
		[
			"-C",
			root,
			"merge-tree",
			"--write-tree",
			"--no-messages",
			"--name-only",
			"-z",
			ours,
			theirs,
		],
		{ encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] },
	);
	const failed = (/** @type {string} */ why) => ({
		tree: null,
		conflicted: null,
		error: `git merge-tree failed (${why})`,
	});
	if (r.error) return failed(r.error.message);
	if (r.status !== 0 && r.status !== 1)
		return failed(String(r.stderr).trim() || `exited ${r.status}`);
	const [tree, ...rest] = String(r.stdout).split("\0");
	if (!tree) return failed("it printed no tree");
	const end = rest.indexOf("");
	const conflicted =
		r.status === 1 ? rest.slice(0, end < 0 ? rest.length : end) : [];
	return { tree, conflicted, error: null };
}

/**
 * @param {string} [cwd]
 * @param {number} [timeout]
 * @returns {GitReader}
 */
const gitReader = (cwd, timeout) => (args, noMatch) =>
	gitOutcome(args, noMatch, cwd, timeout);

/**
 * @param {readonly string[]} args
 * @param {import("node:child_process").ExecFileOptions} [opts]
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
async function execGitAsync(args, opts = {}) {
	const { stdout, stderr } = await pExecFile(
		gitBinary(),
		args,
		gitSpawnOptions({ encoding: "utf8", ...opts }, args),
	);
	return { stdout: String(stdout), stderr: String(stderr) };
}

module.exports = {
	EMPTY_TREE,
	scrubbedGitEnv,
	SHORT_SHA,
	SHA_SHAPE,
	SHA_RE,
	WIDE_SHA,
	gitBinary,
	gitSpawnOptions,
	execGit,
	execProgram,
	gitAnswer,
	gitOrNull,
	gitCommonDir,
	gitDirs,
	BOTH_DIRS_ARGS,
	parseGitDirs,
	gitCommonDirOrThrow,
	repoRoot,
	revParseWithCommonDirOrThrow,
	spawnGitSync,
	gitOutcome,
	gitReader,
	writeMergeTree,
	execGitAsync,
	HOOK_GIT_TIMEOUT_MS,
	GIT_TIMEOUT_MS,
};
