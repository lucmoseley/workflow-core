#!/usr/bin/env node
const {
	execGit,
	gitBinary,
	gitSpawnOptions,
	GIT_TIMEOUT_MS,
	scrubbedGitEnv,
} = require("./git.js");
const fs = require("node:fs");
const path = require("node:path");
const { pidAlive } = require("./arbiter-proc.js");
const { shellQuote } = require("./sh-quote.mts");
const { caught, ignoreFailure, orFallback } = require("./caught.js");
const { isUnder } = require("./is-under.mts");
const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");
const { writeFd } = require("./write-fd.js");
const { readConfig } = require("./workflow-core-config.js");
const { WORKTREES } = require("./worktree-dirs.js");
const { withMergeParents } = require("./merge-heads.js");
const { SUITE_NOT_RUN_EXIT } = require("./suite-output.js");
const { pidLock } = require("./pid-lock.js");
const { commitSha } = require("./commit-sha.js");
const { sweepDeadAsides } = require("./atomic-write.js");
const { dataOrNull, readText } = require("./file-read.js");
const { escapeRe } = require("./regex-group.mts");

/** @typedef {import("./dirty-tree.js").ExecFn} ExecFn */

/** @type {ExecFn} */
const execGitFn = (_file, args, options) =>
	execGit(
		args,
		/** @type {import("node:child_process").ExecFileSyncOptions} */ (options),
	);

const ISOLATED_PREFIX = "isolated-";

/**
 * @param {string} cwd
 * @param {"pipe" | "ignore"} stderr
 */
const buildIsolatedGitOptions = (cwd, stderr) => ({
	cwd,
	encoding: /** @type {const} */ ("utf8"),
	stdio: /** @type {["ignore", "pipe", "pipe" | "ignore"]} */ ([
		"ignore",
		"pipe",
		stderr,
	]),
	timeout: GIT_TIMEOUT_MS,
});

/** @param {ReturnType<typeof readText>} link */
const readGitDir = (link) =>
	/^gitdir: (.+)$/m.exec(dataOrNull(link) ?? "")?.[1];

const SHARED_ARTEFACTS = ["node_modules"];

/**
 * @param {string} dir
 * @returns {string[]}
 */
function readLinkedPaths(dir) {
	const declared = orFallback(
		() => readConfig({ root: dir, quiet: true }).worktreeLinks,
		undefined,
	);
	return [
		...new Set([...SHARED_ARTEFACTS, ...(declared ?? []).map(normalisedLink)]),
	];
}

/**
 * @param {string} entry
 * @returns {string}
 */
function normalisedLink(entry) {
	const normalised = path.normalize(entry);
	return normalised.endsWith(path.sep) ? normalised.slice(0, -1) : normalised;
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function linkedIgnorePatterns(dir) {
	return readLinkedPaths(dir)
		.map((artefact) => path.join(dir, artefact))
		.filter((link) =>
			orFallback(() => fs.lstatSync(link).isSymbolicLink(), false),
		)
		.map(
			(link) =>
				`/${path
					.relative(dir, link)
					.split(path.sep)
					.join("/")
					.replace(/[\\*?[\]{}()!+@]/g, "\\$&")}`,
		);
}

/**
 * @typedef {{ mkdirSync: typeof import("node:fs").mkdirSync,
 *   symlinkSync: typeof import("node:fs").symlinkSync,
 *   readdirSync: typeof import("node:fs").readdirSync,
 *   unlinkSync: typeof import("node:fs").unlinkSync,
 *   lstatSync: typeof import("node:fs").lstatSync,
 *   readlinkSync: typeof import("node:fs").readlinkSync,
 *   realpathSync: typeof import("node:fs").realpathSync,
 *   rmSync: typeof import("node:fs").rmSync,
 *   copyFileSync: typeof import("node:fs").copyFileSync,
 *   existsSync: typeof import("node:fs").existsSync }} WorktreeFs
 */

/**
 * @param {string} dir
 * @param {{ worktreeFs: WorktreeFs, err: { write: (s: string) => unknown } }} by
 */
function removeLeftover(dir, { worktreeFs, err }) {
	try {
		worktreeFs.rmSync(dir, { recursive: true, force: true });
	} catch (error) {
		err.write(
			`isolated worktree: could not remove ${dir}, which git no longer registers (${error}) — remove it by hand with \`rm -rf ${shellQuote(dir)}\`.\n`,
		);
	}
}

/** @param {string} dir */
function isUnregistered(dir) {
	const link = readText(path.join(dir, ".git"));
	if (link.state === "absent") return true;
	const gitDir = readGitDir(link);
	return gitDir !== undefined && !fs.existsSync(path.resolve(dir, gitDir));
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {{ execFn?: ExecFn, worktreeFs?: WorktreeFs, err?: { write: (s: string) => unknown } }} [options]
 */
function removeIsolated(
	root,
	dir,
	{ execFn = execGitFn, worktreeFs = fs, err = process.stderr } = {},
) {
	unlinkArtefacts(dir, worktreeFs);
	try {
		const args = ["worktree", "remove", "--force", dir];
		execFn(
			gitBinary(),
			args,
			gitSpawnOptions(buildIsolatedGitOptions(root, "ignore"), args),
		);
	} catch (error) {
		if (worktreeFs.existsSync(dir) && isUnregistered(dir)) {
			removeLeftover(dir, { worktreeFs, err });
			return;
		}
		err.write(
			`isolated worktree: could not remove the worktree at ${dir} (${error}) — remove it by hand with \`git worktree remove --force ${shellQuote(dir)}\`.\n`,
		);
	}
}

/**
 * @param {string} dir
 * @param {WorktreeFs} [worktreeFs]
 */
function unlinkArtefacts(dir, worktreeFs = fs) {
	for (const artefact of readLinkedPaths(dir))
		ignoreFailure(() => {
			const link = path.join(dir, artefact);
			const parent = worktreeFs.realpathSync(path.dirname(link));
			if (
				isUnder(parent, [worktreeFs.realpathSync(dir)], path.sep) &&
				worktreeFs.lstatSync(link).isSymbolicLink()
			)
				worktreeFs.unlinkSync(link);
		});
}

const ISOLATED_NAME = new RegExp(
	`^${escapeRe(ISOLATED_PREFIX)}(\\d+)(?:-\\d+)?$`,
);

/**
 * @param {string} root
 * @param {string} dir
 */
const isIsolatedOf = (root, dir) =>
	path.dirname(dir) === path.join(root, WORKTREES) &&
	ISOLATED_NAME.test(path.basename(dir));

/** @param {string} dir */
const isIsolated = (dir) =>
	isIsolatedOf(
		path.resolve(path.dirname(dir), path.relative(WORKTREES, ".")),
		dir,
	);

/**
 * @param {string} root
 * @param {{ execFn?: ExecFn, worktreeFs?: WorktreeFs, err?: { write: (s: string) => unknown }, alive?: (pid: number) => boolean }} options
 * @returns {string[]}
 */
function sweepIsolated(
	root,
	{
		execFn = execGitFn,
		worktreeFs = fs,
		err = process.stderr,
		alive = pidAlive,
	},
) {
	const base = path.join(root, WORKTREES);
	/** @type {string[]} */
	let entries;
	try {
		entries = worktreeFs.readdirSync(base);
	} catch (error) {
		if (caught(error).code !== "ENOENT")
			err.write(
				`isolated worktree: could not read ${base} (${error}) — leftover worktrees are NOT being swept.\n`,
			);
		pruneWorktreeRegistrations(root, { execFn, err });
		return [];
	}
	/** @type {string[]} */
	const removed = [];
	const stems = new Set(
		entries.map((name) =>
			name.endsWith(LOCK_SUFFIX) ? name.slice(0, -LOCK_SUFFIX.length) : name,
		),
	);
	for (const name of stems) {
		const pid = Number(ISOLATED_NAME.exec(name)?.[1]);
		if (!Number.isInteger(pid) || pid <= 0) continue;
		// lucmoseley/mantahostels#2034
		if (pid !== process.pid && alive(pid)) continue;
		const dir = path.join(base, name);
		const lock = `${dir}${LOCK_SUFFIX}`;
		if (slotLock(lock).holder() !== null) continue;
		if (entries.includes(name)) {
			removeIsolated(root, dir, { execFn, worktreeFs, err });
			removed.push(name);
		}
		ignoreFailure(() => fs.rmSync(lock, { force: true }));
	}
	sweepDeadAsides(base, alive);
	pruneWorktreeRegistrations(root, { execFn, err });
	return removed;
}

/**
 * @param {string} root
 * @param {{ execFn: ExecFn, err: { write: (s: string) => unknown } }} options
 */
function pruneWorktreeRegistrations(root, { execFn, err }) {
	try {
		const args = ["worktree", "prune"];
		execFn(
			gitBinary(),
			args,
			gitSpawnOptions(buildIsolatedGitOptions(root, "ignore"), args),
		);
	} catch (error) {
		err.write(
			`isolated worktree: could not prune stale worktree records (${error}).\n`,
		);
	}
}

/** @typedef {{ execFn?: ExecFn, worktreeFs?: WorktreeFs, err?: { write: (s: string) => unknown }, tree?: string, head?: string }} CreateOptions */

/**
 * workflow-core#7973
 *
 * @param {string} root
 * @param {CreateOptions & { pid?: number }} options
 * @returns {{ dir: string, error: null }|{ dir: null, error: string }}
 */
function createIsolated(root, { pid = process.pid, ...options }) {
	return createAt(
		root,
		path.join(root, WORKTREES, `${ISOLATED_PREFIX}${String(pid)}`),
		options,
	);
}

/**
 * @param {ExecFn} execFn
 * @returns {(args: string[], cwd: string) => string}
 */
const gitRunner = (execFn) => (args, cwd) =>
	String(
		execFn(
			gitBinary(),
			args,
			gitSpawnOptions(buildIsolatedGitOptions(cwd, "pipe"), args),
		),
	);

/**
 * @param {string} root
 * @param {string} dir
 * @param {CreateOptions} options
 * @returns {{ dir: string, error: null }|{ dir: null, error: string }}
 */
function createAt(
	root,
	dir,
	{
		execFn = execGitFn,
		worktreeFs = fs,
		err = process.stderr,
		tree,
		head = "HEAD",
	},
) {
	const run = gitRunner(execFn);
	try {
		worktreeFs.mkdirSync(path.dirname(dir), { recursive: true });
		/** @type {string[]} */
		let add = ["--detach", dir, head];
		if (tree !== undefined)
			add =
				commitSha(root, head, execFn) === null
					? ["--orphan", dir]
					: ["--detach", "--no-checkout", dir, head];
		run(["worktree", "add", ...add], root);
	} catch (error) {
		return {
			dir: null,
			error: `could not create a worktree at ${dir}: ${error}`,
		};
	}
	if (tree !== undefined)
		try {
			run(["read-tree", "-u", "--reset", tree], dir);
		} catch (error) {
			removeIsolated(root, dir, { execFn, worktreeFs, err });
			return {
				dir: null,
				error: `could not check ${tree} out into ${dir}: ${error}`,
			};
		}
	const linkFault = linkArtefacts(root, dir, worktreeFs);
	if (linkFault !== null) {
		removeIsolated(root, dir, { execFn, worktreeFs, err });
		return { dir: null, error: linkFault };
	}
	return { dir, error: null };
}

const LOCK_SUFFIX = ".lock";

const KEPT_HOLDERS = ["run-vitest.js", "queue-run.js"];

// guess, workflow-core#7967
const KEPT_SLOTS = 2;

/** @param {string} lock */
const slotLock = (lock) => pidLock(lock, KEPT_HOLDERS);

const MID_OPERATION = [
	"MERGE_HEAD",
	"CHERRY_PICK_HEAD",
	"REVERT_HEAD",
	"BISECT_LOG",
	"rebase-merge",
	"rebase-apply",
	path.join("info", "sparse-checkout"),
];

/**
 * @param {string} dir
 * @returns {string|null}
 */
function leftGitState(dir) {
	const gitDir = readGitDir(readText(path.join(dir, ".git")));
	if (gitDir === undefined) return `${dir}/.git names no git directory`;
	const left = MID_OPERATION.find((name) =>
		fs.existsSync(path.resolve(dir, gitDir, name)),
	);
	return left === undefined ? null : `${dir} carries git's ${left}`;
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {{ tree: string, head: string }} at
 * @param {{ execFn: ExecFn, worktreeFs: WorktreeFs }} by
 * @returns {string|null}
 */
function moveKept(root, dir, { tree, head }, { execFn, worktreeFs }) {
	const run = gitRunner(execFn);
	try {
		unlinkArtefacts(dir, worktreeFs);
		run(["clean", "-ffdxq"], dir);
		run(["checkout-index", "-a", "-f", "-u"], dir);
		run(["read-tree", "-u", "--reset", tree], dir);
		const sha = commitSha(root, head, execFn);
		if (sha !== null) run(["update-ref", "--no-deref", "HEAD", sha], dir);
	} catch (error) {
		return `could not move ${dir} to ${tree}: ${error}`;
	}
	return linkArtefacts(root, dir, worktreeFs);
}

/**
 * @param {string} root
 * @param {{ owner: number, tree: string, head?: string, execFn?: ExecFn, worktreeFs?: WorktreeFs,
 *   err?: { write: (s: string) => unknown } }} options
 * @returns {{ dir: string, release: () => void }|null}
 */
function openKept(
	root,
	{
		owner,
		tree,
		head = "HEAD",
		execFn = execGitFn,
		worktreeFs = fs,
		err = process.stderr,
	},
) {
	const base = path.join(root, WORKTREES);
	worktreeFs.mkdirSync(base, { recursive: true });
	for (let slot = 0; slot < KEPT_SLOTS; slot++) {
		const dir = path.join(
			base,
			`${ISOLATED_PREFIX}${String(owner)}-${String(slot)}`,
		);
		const lock = slotLock(`${dir}${LOCK_SUFFIX}`);
		if (!lock.acquire()) continue;
		const release = () => lock.release();
		if (worktreeFs.existsSync(dir)) {
			const fault =
				leftGitState(dir) ??
				moveKept(root, dir, { tree, head }, { execFn, worktreeFs });
			if (fault === null) return { dir, release };
			err.write(`isolated worktree: ${fault} — building it afresh.\n`);
			removeIsolated(root, dir, { execFn, worktreeFs, err });
		}
		const made = createAt(root, dir, { execFn, worktreeFs, err, tree, head });
		if (made.dir !== null) return { dir, release };
		err.write(`isolated worktree: ${made.error}\n`);
		release();
	}
	return null;
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {WorktreeFs} [worktreeFs]
 * @returns {string|null}
 */
function linkArtefacts(root, dir, worktreeFs = fs) {
	for (const artefact of readLinkedPaths(dir)) {
		const source = path.join(root, artefact);
		if (!worktreeFs.existsSync(source)) continue;
		try {
			linkArtefact(source, { dir, artefact }, worktreeFs);
		} catch (error) {
			return `could not link ${artefact} into ${dir}: ${error}`;
		}
	}
	return null;
}

/**
 * @param {string} source
 * @param {{ dir: string, artefact: string }} at
 * @param {WorktreeFs} worktreeFs
 */
function linkArtefact(source, { dir, artefact }, worktreeFs) {
	const target = path.join(dir, artefact);
	const shared = SHARED_ARTEFACTS.includes(artefact);
	const held = shared
		? worktreeFs.lstatSync(target, { throwIfNoEntry: false })
		: undefined;
	if (held && !held.isSymbolicLink()) return;
	if (!shared && worktreeFs.existsSync(target)) return;
	worktreeFs.mkdirSync(path.dirname(target), { recursive: true });
	if (held) worktreeFs.unlinkSync(target);
	worktreeFs.symlinkSync(source, target, "dir");
	if (held) hideReplacedLinkFromStatus(dir, artefact);
}

/**
 * @param {string} dir
 * @param {string} artefact
 */
function hideReplacedLinkFromStatus(dir, artefact) {
	const run = gitRunner(execGitFn);
	if (run(["ls-files", "--", artefact], dir) === "") return;
	run(["update-index", "--skip-worktree", "--", artefact], dir);
}

/**
 * @param {string} root
 * @param {string} dir
 * @returns {string|null}
 */
function unlinkedArtefactFault(root, dir) {
	const own = SHARED_ARTEFACTS.find(
		(artefact) =>
			fs.existsSync(path.join(root, artefact)) &&
			!fs.lstatSync(path.join(dir, artefact)).isSymbolicLink(),
	);
	return own === undefined
		? null
		: `could not link ${own} into ${dir}: the tree holds its own`;
}

const QUEUE_RUN = path.join(__dirname, "..", "queue-run.js");

/**
 * @param {string} root
 * @param {string} tree
 * @param {string} command
 * @param {{ env?: NodeJS.ProcessEnv, onStart?: () => void, gate?: boolean }} [options]
 * @returns {{ error: string }|{ error: null, status: number|null, output: string, spawnError: Error|undefined }}
 */
function runInTree(
	root,
	tree,
	command,
	{ env = process.env, onStart, gate = false } = {},
) {
	/** @type {NodeJS.ProcessEnv} */
	const clean = scrubbedGitEnv(withMergeParents(root, env));
	/** @type {ExecFn} */
	const execFn = (_file, args, options) =>
		execGit(args, { ...options, env: clean });
	sweepIsolated(root, { execFn });
	const made = createIsolated(root, { execFn, tree });
	if (made.dir === null) return { error: made.error };
	try {
		onStart?.();
		const [file, args] = gate
			? [process.execPath, [QUEUE_RUN, "--gate", "--tree", tree, "--", command]]
			: ["sh", ["-c", 'sh -c "$1" </dev/null 2>&1', "sh", command]];
		const r = spawnRaw(file, args, {
			cwd: made.dir,
			env: clean,
			stdio: ["ignore", "pipe", "inherit"],
			timeout: NO_TIMEOUT,
		});
		return {
			error: null,
			status: r.status,
			output: r.stdout,
			spawnError: r.error,
		};
	} finally {
		removeIsolated(root, made.dir, { execFn });
	}
}

/** @param {string[]} argv */
function main(argv) {
	const [mode, ...rest] = argv;
	const gate = rest[0] === "--gate";
	const [command, ...extra] = gate ? rest.slice(1) : rest;
	if (mode !== "run" || !command || extra.length > 0) {
		writeFd(2, "usage: node isolated-worktree.js run [--gate] <command>\n");
		return 64;
	}
	/** @type {(args: string[]) => string} */
	const git = (args) =>
		execGit(args, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: GIT_TIMEOUT_MS,
		}).trim();
	let tree;
	let root;
	try {
		tree = git(["write-tree"]);
	} catch (error) {
		writeFd(2, `git could not write the commit's tree: ${error}\n`);
		return 2;
	}
	try {
		root = fs.realpathSync(git(["rev-parse", "--show-toplevel"]));
	} catch (error) {
		writeFd(2, `git could not name this checkout's top level: ${error}\n`);
		return 2;
	}
	const r = runInTree(root, tree, command, { gate });
	if (r.error !== null) {
		writeFd(2, `${r.error.trim()}\n`);
		return 2;
	}
	writeFd(1, r.output);
	if (r.spawnError) writeFd(1, `${r.spawnError.message}\n`);
	return r.status === 0 || r.status === SUITE_NOT_RUN_EXIT ? r.status : 3;
}

if (require.main === module) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		writeFd(2, `isolated worktree: ${caught(error).message}\n`);
		process.exitCode = 2;
	}
}

module.exports = {
	isIsolated,
	isIsolatedOf,
	createIsolated,
	openKept,
	linkArtefacts,
	linkedIgnorePatterns,
	readLinkedPaths,
	removeIsolated,
	runInTree,
	sweepIsolated,
	unlinkArtefacts,
	unlinkedArtefactFault,
};
