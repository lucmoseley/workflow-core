const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
	entryPid,
	entryProcStart,
	readLiveOrLog,
	readSessionEntries,
} = require("./arbiter-core.js");
const { holderAlive, readProcStartOf } = require("./arbiter-proc.js");
const { caught } = require("./caught.js");
const { childFailure, childVerdict } = require("./child-failure.js");
const { spawnRaw } = require("./child-spawn.js");
const { closeFiledIssue } = require("./close-filed-issue.mts");
const { asObject, stringRecord } = require("./json-shape.mts");
const {
	adminDirOf,
	fetchShared,
	git,
	readProcesses,
	readWorktreesOrThrow,
	rootOf,
} = require("./checkout-repo.js");
const {
	ageOf,
	reapStores,
	removeTree,
	unlinkDepLink,
	YOUNG_MS,
} = require("./dep-store.js");
const { deref } = require("./deref.js");
const {
	describeBelow,
	isBelow,
	PRESSURE_FREE_FRACTION,
	readDiskFree,
} = require("./disk-free.mts");
const { writeFileAtomic } = require("./atomic-write.js");
const { readText } = require("./file-read.js");
const { gh } = require("./gh.js");
const {
	GIT_TIMEOUT_MS,
	execGit,
	gitCommonDirOrThrow,
	spawnGitSync,
	WIDE_SHA,
} = require("./git.js");
const {
	isIsolated,
	sweepIsolated,
	unlinkArtefacts,
} = require("./isolated-worktree.js");
const { readJsonl } = require("./jsonl.js");
const {
	findHandEdit,
	isMakerAlive,
	parseLanderTreeName,
} = require("./lander-tree.mts");
const { ownerTicketOf } = require("./owner-ticket.mts");
const { pushedRef, VERIFIED_REF } = require("./landing-refs.js");
const {
	dropWorktreeFiling,
	readFiledWorktrees,
	readWorktreeEdits,
	readWorktreeFiling,
	readWorktreeRefs,
} = require("./orphan-filings.js");
const { pidLock } = require("./pid-lock.js");
const { requiredGroup } = require("./regex-group.mts");
const { shellQuote } = require("./sh-quote.mts");
const {
	readJobCwds,
	worktreeHolding,
	worktreeLabel,
} = require("./session-worktrees.js");
const {
	isSessionWorktreeDir,
	STORES,
	WORKTREES,
} = require("./worktree-dirs.js");
const { requireKey } = require("./workflow-core-config.js");

// workflow-core#4366 guess
const KEEP_MS = 3 * 24 * 60 * 60_000; // ruling:R7738-780
const REAPED_RECORD = "wfc-reaped-worktrees.jsonl";
const REPORTED_RECORD = "wfc-reap-reported.json";
// workflow-core#7478 guess
const STRANDED_MS = KEEP_MS;
const STRANDED_RECORD = "wfc-stranded-worktrees.jsonl";
const STRANDED_DIR = "wfc-stranded";
const HOLDER_RECORD = "wfc-holder.json";
const ENDED = new Set(["done", "failed"]);
const REAP_HOLDERS = ["session-checkout.js"];
const UNREAD_EDITS = "\0unread";

/**
 * @typedef {{ dir: string, idleMs: number, last: string, dirty: number,
 *   unlanded: number, filed: string | null, unread: string | null }} UnfinishedTree
 * @typedef {{ patch: string | null, untracked: string | null }} SavedChanges
 * @typedef {{ program: "git" | "tar", args: string[] }} RestoreStep
 * @typedef {SavedChanges & { path: string, ref: string, head: string,
 *   idleMs: number, at: string }} ArchivedTree
 * @typedef {{ removed: string[], archived: ArchivedTree[], unfinished: UnfinishedTree[], unregistered: string[],
 *   pruned: string[], strays: string[], stores: string[], closed: string[], failed: string[],
 *   landerRemoved: string[], landerKept: { dir: string, why: string }[],
 *   landerRefs: string[],
 *   fetchFailed: string | null, pressure: string | null }} Reaped
 * @typedef {{ now: number, cwds: string[], record: string, common: string }}
 *   Pass
 * @typedef {{ job: string, seat: string, path: string, head: string,
 *   at: string }} ReapedTree
 */

/** @param {string} admin @param {string} sessionId */
function writeHolder(admin, sessionId) {
	const own = (readSessionEntries("own") ?? [])
		.filter(({ entry }) => entry.sessionId === sessionId)
		.map(({ entry }) => ({
			pid: entryPid(entry),
			procStart: entryProcStart(entry),
		}))
		.find(
			({ pid, procStart }) =>
				pid !== null &&
				procStart !== null &&
				readProcStartOf(pid) === String(procStart),
		);
	writeFileAtomic(
		path.join(admin, HOLDER_RECORD),
		`${JSON.stringify({ sessionId, pid: own?.pid ?? null, procStart: own?.procStart ?? null })}\n`,
	);
}

/** @param {string} admin @param {Set<string> | null} live */
function isHeldByLiveSession(admin, live) {
	const file = path.join(admin, HOLDER_RECORD);
	const read = readText(file);
	if (read.state === "absent") return false;
	/** @type {unknown} */
	let parsed;
	try {
		if (read.state === "unreadable") throw read.error;
		parsed = JSON.parse(read.data);
	} catch (err) {
		throw new Error(`${file} will not parse: ${caught(err).message}`, {
			cause: err,
		});
	}
	const record = asObject(parsed);
	if (typeof record?.sessionId !== "string")
		throw new Error(`${file} names no holder session`);
	const { pid, procStart, bootId } = record;
	return (
		live === null ||
		live.has(record.sessionId) ||
		holderAlive({
			pid: typeof pid === "number" || typeof pid === "string" ? pid : null,
			procStart:
				typeof procStart === "number" || typeof procStart === "string"
					? procStart
					: null,
			bootId: typeof bootId === "string" ? bootId : null,
		})
	);
}

/**
 * @param {string} dir
 * @param {number} now
 * @returns {Omit<UnfinishedTree, "filed" | "unread">}
 */
function readWorktreeState(dir, now) {
	const dirty = git(
		[
			"--no-optional-locks",
			"status",
			"--porcelain",
			"--",
			".",
			":(top,exclude)node_modules",
		],
		dir,
	);
	const unlanded = Number(
		git(
			[
				"rev-list",
				"--count",
				"HEAD",
				"--not",
				...new Set([VERIFIED_REF, pushedRef({ tree: dir })]),
			],
			dir,
		),
	);
	const [at = "0", ...subject] = git(
		["log", "-1", "--format=%ct %h %s"],
		dir,
	).split(" ");
	const index = path.join(adminDirOf(dir), "index");
	const written = fs.statSync(index, { throwIfNoEntry: false })?.mtimeMs ?? 0;
	return {
		dir,
		idleMs: now - Math.max(written, Number(at) * 1000),
		last: subject.join(" "),
		dirty: dirty ? dirty.split("\n").length : 0,
		unlanded,
	};
}

/** @param {import("./session-worktrees.js").JobCwd} j */
const isRunning = (j) => j.state === null || !ENDED.has(j.state) || j.at === 0;

/** @param {string[]} cwds @param {number} now @param {boolean} underDiskPressure */
function readOccupied(cwds, now, underDiskPressure) {
	const { jobs, unread } = readJobCwds();
	const running = [...cwds, ...jobs.filter(isRunning).map((j) => j.cwd)];
	const ended = jobs.filter((j) => !isRunning(j)).map((j) => j.cwd);
	const occupied = [
		...running,
		...jobs
			.filter(
				(j) => !isRunning(j) && !underDiskPressure && now - j.at < KEEP_MS,
			)
			.map((j) => j.cwd),
	];
	return { ended, jobs, occupied, running, unread };
}

// workflow-core#7836
const CACHE_DIR = "node-compile-cache";

const sharedCacheParent = () =>
	process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");

/** @param {unknown} err */
const isMissing = (err) =>
	/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT";

/** @param {Reaped} out */
function sweepReapingCaches(out) {
	const parent = sharedCacheParent();
	/** @type {string[]} */
	let names;
	try {
		names = fs.readdirSync(parent);
	} catch (err) {
		if (!isMissing(err))
			out.failed.push(`${parent}: ${caught(err).message.trim()}`);
		return;
	}
	for (const name of names)
		if (name.startsWith(`${CACHE_DIR}.reaping-`))
			fs.rmSync(path.join(parent, name), { recursive: true, force: true });
}

/** @param {Reaped} out */
function clearSharedCompileCache(out) {
	const shared = path.join(sharedCacheParent(), CACHE_DIR);
	const doomed = `${shared}.reaping-${process.pid}`;
	try {
		fs.renameSync(shared, doomed);
	} catch (err) {
		if (!isMissing(err))
			out.failed.push(`${shared}: ${caught(err).message.trim()}`);
		return;
	}
	fs.rmSync(doomed, { recursive: true, force: true });
}

/** @param {string} dir @param {Reaped} out */
function dropCompileCache(dir, out) {
	try {
		fs.rmSync(path.join(adminDirOf(dir), CACHE_DIR), {
			recursive: true,
			force: true,
		});
	} catch (err) {
		out.failed.push(`${dir}: ${caught(err).message.trim()}`);
	}
}

/** @param {string[]} unread @param {Reaped} out */
function holdForUnread(unread, out) {
	for (const u of unread)
		out.failed.push(
			`${u} — a job it holds may be resumable, so no worktree is removed until it reads`,
		);
	return unread.length > 0;
}

/**
 * @typedef {{ pass: Pass, jobs: import("./session-worktrees.js").JobCwd[],
 *   held: boolean, live: Set<string> | null }} TreeCtx
 */

/**
 * @param {string} root
 * @param {Pass} pass
 * @param {Reaped} out
 * @returns {string[]}
 */
function reapWorktrees(root, pass, out) {
	const registered = readWorktreesOrThrow(root);
	const disk = readDiskFree(root);
	if (!disk.ok)
		out.failed.push(
			`disk unreadable: ${disk.dir}: ${disk.error} — ended jobs' worktrees keep their 3-day hold this pass`,
		);
	const underDiskPressure = isBelow(disk, PRESSURE_FREE_FRACTION);
	const { ended, jobs, occupied, running, unread } = readOccupied(
		pass.cwds,
		pass.now,
		underDiskPressure,
	);
	/** @type {TreeCtx} */
	const ctx = {
		pass,
		jobs,
		held: holdForUnread(unread, out),
		live: readLiveOrLog("session-checkout reap"),
	};
	/** @type {string[]} */
	const standing = [];
	for (const dir of registered) {
		const stands =
			!isSessionWorktreeDir(root, dir) ||
			isIsolated(dir) ||
			!fs.existsSync(dir) ||
			ageOf(dir, pass.now) < YOUNG_MS ||
			occupied.some((cwd) => worktreeHolding(cwd, [dir])) ||
			reapTree(root, dir, ctx, out);
		if (!stands) continue;
		standing.push(dir);
		const holds = (/** @type {string} */ cwd) => worktreeHolding(cwd, [dir]);
		if (fs.existsSync(dir) && ended.some(holds) && !running.some(holds))
			dropCompileCache(dir, out);
	}
	sweepReapingCaches(out);
	if (disk.ok && underDiskPressure) {
		clearSharedCompileCache(out);
		out.pressure = describeBelow(disk, PRESSURE_FREE_FRACTION);
	}
	return standing;
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {TreeCtx} ctx
 * @param {Reaped} out
 */
function reapTree(root, dir, { pass, jobs, held, live }, out) {
	try {
		const admin = adminDirOf(dir);
		if (
			fs.existsSync(path.join(admin, "locked")) ||
			isHeldByLiveSession(admin, live)
		)
			return true;
		const state = readWorktreeState(dir, pass.now);
		if (state.dirty > 0 || state.unlanded > 0) {
			const filed = readWorktreeFiling(
				pass.common,
				worktreeLabel(root, dir),
				readWorktreeEdits(dir) ?? [UNREAD_EDITS],
			);
			const ticket =
				filed === null && !held && state.idleMs >= STRANDED_MS
					? readTicketDone(root, dir)
					: { done: false, unread: null };
			if (ticket.done) {
				out.archived.push(archiveWorktree(root, dir, { pass, jobs, state }));
				return false;
			}
			out.unfinished.push({ ...state, filed, unread: ticket.unread });
			return true;
		}
		if (held) return true;
		removeWorktree(root, dir, { pass, jobs, force: false });
		out.removed.push(dir);
		return false;
	} catch (err) {
		out.failed.push(`${dir}: ${caught(err).message.trim()}`);
		return true;
	}
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {{ pass: Pick<Pass, "record" | "now">,
 *   jobs: import("./session-worktrees.js").JobCwd[], force: boolean }} how
 */
function removeWorktree(root, dir, { pass, jobs, force }) {
	recordReaped(
		pass,
		dir,
		jobs.filter((j) => worktreeHolding(j.cwd, [dir])),
	);
	unlinkDepLink(dir);
	git(["worktree", "remove", ...(force ? ["--force"] : []), dir], root);
}

/**
 * @param {string} root @param {string} dir
 * @returns {{ done: boolean, unread: string | null }}
 */
function readTicketDone(root, dir) {
	const n = ownerTicketOf(path.basename(dir));
	if (n === null) return { done: true, unread: null };
	try {
		const repo = requireKey("tracker", { root });
		const state = gh(
			[
				"issue",
				"view",
				String(n),
				"--repo",
				repo,
				"--json",
				"state",
				"--jq",
				".state",
			],
			{ cwd: root },
		).trim();
		if (state === "CLOSED") return { done: true, unread: null };
		if (state === "OPEN") return { done: false, unread: null };
		return { done: false, unread: `#${n} read as "${state}"` };
	} catch (err) {
		return {
			done: false,
			unread: `#${n}: ${caught(err).message.trim().split("\n")[0]}`,
		};
	}
}

/**
 * @param {string} common @param {string} name @param {string} head
 */
function buildStrandedKey(common, name, head) {
	const taken = (/** @type {string} */ candidate) =>
		fs.existsSync(path.join(common, STRANDED_DIR, candidate)) ||
		spawnGitSync(
			["show-ref", "--verify", "--quiet", `refs/stranded/${candidate}`],
			{
				cwd: common,
				stdio: "ignore",
				timeout: GIT_TIMEOUT_MS,
			},
		).status === 0;
	const stem = `${name}-${head.slice(0, WIDE_SHA)}`;
	let key = taken(name) ? stem : name;
	for (let i = 2; taken(key); i++) key = `${stem}-${i}`;
	return key;
}

/**
 * @param {string} dir @param {string} archive
 * @returns {string | null}
 */
function saveUntracked(dir, archive) {
	const listed = git(
		[
			"ls-files",
			"-z",
			"--others",
			"--exclude-standard",
			"--",
			".",
			":(top,exclude)node_modules",
		],
		dir,
	);
	if (listed === "") return null;
	const tarball = path.join(archive, "untracked.tar");
	const failed = childFailure(
		childVerdict(
			spawnRaw("tar", ["--null", "-T", "-", "-cf", tarball], {
				cwd: dir,
				input: listed,
				timeout: GIT_TIMEOUT_MS,
			}),
		),
	);
	if (failed) throw new Error(`tar of untracked files: ${failed}`);
	return tarball;
}

/**
 * @param {string} dir @param {string} archive
 * @returns {string | null}
 */
function saveChanges(dir, archive) {
	const changes = path.join(archive, "changes.patch");
	git(
		[
			"diff",
			"HEAD",
			"--binary",
			"--no-ext-diff",
			"--no-textconv",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			`--output=${changes}`,
		],
		dir,
	);
	if (fs.statSync(changes).size > 0) return changes;
	fs.rmSync(changes);
	return null;
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {{ pass: Pass, jobs: import("./session-worktrees.js").JobCwd[],
 *   state: { idleMs: number } }} how
 * @returns {ArchivedTree}
 */
function archiveWorktree(root, dir, { pass, jobs, state }) {
	const head = git(["rev-parse", "HEAD"], dir);
	const key = buildStrandedKey(pass.common, path.basename(dir), head);
	const ref = `refs/stranded/${key}`;
	const archive = path.join(pass.common, STRANDED_DIR, key);
	fs.mkdirSync(archive, { recursive: true });
	/** @type {ArchivedTree} */
	let disposed;
	try {
		disposed = {
			path: dir,
			ref,
			head,
			patch: saveChanges(dir, archive),
			untracked: saveUntracked(dir, archive),
			idleMs: state.idleMs,
			at: new Date(pass.now).toISOString(),
		};
		git(["update-ref", ref, head], root);
	} catch (err) {
		fs.rmSync(archive, { recursive: true, force: true });
		throw err;
	}
	fs.appendFileSync(
		path.join(pass.common, STRANDED_RECORD),
		`${JSON.stringify(disposed)}\n`,
	);
	removeWorktree(root, dir, { pass, jobs, force: true });
	return disposed;
}

/**
 * @param {Pick<Pass, "record" | "now">} pass
 * @param {string} dir
 * @param {import("./session-worktrees.js").JobCwd[]} owners
 */
function recordReaped({ record, now }, dir, owners) {
	if (owners.length === 0) return;
	const head = git(["rev-parse", "HEAD"], dir);
	const at = new Date(now).toISOString();
	fs.appendFileSync(
		record,
		owners
			.map(
				(j) =>
					`${JSON.stringify(/** @type {ReapedTree} */ ({ job: j.id, seat: j.seat, path: dir, head, at }))}\n`,
			)
			.join(""),
	);
}

/** @param {string} record @param {string} id @returns {ReapedTree | null} */
function readReaped(record, id) {
	/** @type {ReapedTree | null} */
	let last = null;
	for (const r of readJsonl(record)?.rows ?? []) {
		const { job, seat, path: dir, head, at } = r;
		if (
			job === id &&
			typeof seat === "string" &&
			typeof dir === "string" &&
			typeof head === "string" &&
			typeof at === "string"
		)
			last = { job, seat, path: dir, head, at };
	}
	return last;
}

/** @param {unknown} v @returns {v is string | null} */
const isSavedPath = (v) => v === null || typeof v === "string";

/**
 * @param {string} common @param {ReapedTree} reaped
 * @returns {SavedChanges | null}
 */
function readStranded(common, reaped) {
	for (const r of readJsonl(path.join(common, STRANDED_RECORD))?.rows ?? []) {
		const { patch, untracked } = r;
		if (
			r.path === reaped.path &&
			r.head === reaped.head &&
			r.at === reaped.at &&
			isSavedPath(patch) &&
			isSavedPath(untracked)
		)
			return { patch, untracked };
	}
	return null;
}

/**
 * @param {string} dir @param {SavedChanges} saved
 * @returns {RestoreStep[]}
 */
function buildRestoreSteps(dir, { patch, untracked }) {
	/** @type {RestoreStep[]} */
	const steps = [];
	if (patch) steps.push({ program: "git", args: ["-C", dir, "apply", patch] });
	if (untracked)
		steps.push({ program: "tar", args: ["-xf", untracked, "-C", dir] });
	return steps;
}

/** @param {RestoreStep[]} steps */
const renderSteps = (steps) =>
	steps
		.map(({ program, args }) => [program, ...args].map(shellQuote).join(" "))
		.join(" && ");

class RestoreError extends Error {
	/**
	 * @param {string} message
	 * @param {{ unrestored: RestoreStep[] }} how
	 */
	constructor(message, { unrestored }) {
		super(message);
		this.unrestored = unrestored;
	}
}

/**
 * @param {string} dir @param {SavedChanges} saved
 * @returns {RestoreStep[]}
 */
function restoreStranded(dir, saved) {
	const steps = buildRestoreSteps(dir, saved);
	steps.forEach(({ program, args }, i) => {
		const how = {
			encoding: /** @type {const} */ ("utf8"),
			timeout: GIT_TIMEOUT_MS,
		};
		const failed = childFailure(
			childVerdict(
				program === "git"
					? spawnGitSync(args, how)
					: spawnRaw(program, args, how),
			),
		);
		if (failed)
			throw new RestoreError(`${program}: ${failed}`, {
				unrestored: steps.slice(i),
			});
	});
	return steps;
}

/**
 * @param {string} base
 * @param {string[]} standing
 * @param {Pass} pass
 * @param {Reaped} out
 */
function reapStrays(base, standing, { cwds, now }, out) {
	for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
		const dir = path.join(base, entry.name);
		if (
			!entry.isDirectory() ||
			dir === path.join(base, path.basename(STORES)) ||
			isIsolated(dir) ||
			standing.includes(dir) ||
			ageOf(dir, now) < YOUNG_MS ||
			cwds.some((cwd) => worktreeHolding(cwd, [dir]))
		)
			continue;
		if (fs.existsSync(path.join(dir, ".git"))) {
			out.unregistered.push(dir);
			continue;
		}
		try {
			removeTree(dir);
			out.strays.push(dir);
		} catch (err) {
			out.failed.push(`${dir}: ${caught(err).message.trim()}`);
		}
	}
}

/** @param {string} root @param {string[]} standing @param {Reaped} out */
function sweepSnapshots(root, standing, out) {
	const err = {
		write: (/** @type {string} */ line) => out.failed.push(line.trim()),
	};
	for (const dir of standing)
		if (
			isSessionWorktreeDir(root, dir) &&
			!isIsolated(dir) &&
			fs.existsSync(path.join(dir, WORKTREES))
		)
			sweepIsolated(dir, { err });
}

/**
 * @param {string} dir
 * @param {boolean} unnamed
 * @returns {string | null}
 */
function whyKept(dir, unnamed) {
	if (unnamed)
		return "its name records no lander, so whether one still runs in it cannot be told";
	const edit = findHandEdit(dir);
	return edit === null ? null : `it holds ${edit}`;
}

/** @param {string} root @param {string} dir @param {Reaped} out */
function keepUnreachedHead(root, dir, out) {
	const head = git(["rev-parse", "HEAD"], dir);
	if (git(["for-each-ref", "--count=1", "--contains", head], root) !== "")
		return;
	const ref = `refs/stranded/${path.basename(dir)}`;
	git(["update-ref", ref, head], root);
	out.landerRefs.push(ref);
}

/**
 * @param {string} root
 * @param {string[]} cwds
 * @param {Reaped} out
 */
function sweepLanderTrees(root, cwds, out) {
	for (const dir of readWorktreesOrThrow(root)) {
		const tree = parseLanderTreeName(dir);
		if (
			tree === null ||
			!fs.existsSync(dir) ||
			(tree.maker !== null && isMakerAlive(tree.maker)) ||
			cwds.some((cwd) => worktreeHolding(cwd, [dir]))
		)
			continue;
		const why = whyKept(dir, tree.maker === null);
		if (why !== null) {
			out.landerKept.push({ dir, why });
			continue;
		}
		try {
			keepUnreachedHead(root, dir, out);
			unlinkArtefacts(dir);
			execGit(["worktree", "remove", "--force", "--force", dir], {
				cwd: root,
				stdio: ["ignore", "pipe", "pipe"],
				timeout: GIT_TIMEOUT_MS,
			});
			out.landerRemoved.push(dir);
		} catch (err) {
			out.failed.push(`${dir}: ${caught(err).message.trim()}`);
		}
	}
}

/**
 * @param {string} dir
 * @param {string} label
 */
function buildGoneComment(dir, label) {
	if (isIsolated(dir))
		return `\`${label}\` is gone. It was a test run's launch snapshot, so the edits filed here were copies of those in the checkout it stood under, which the orphaned-edit check reads itself.`;
	if (parseLanderTreeName(dir) !== null)
		return `\`${label}\` is gone. It was a queue lander's throwaway worktree, so there is no tree left for this filing to act on.`;
	return null;
}

/**
 * @param {string} ref
 * @param {{ label: string, root: string, comment: string }} gone
 * @param {Reaped} out
 * @returns {boolean}
 */
function closeGoneFiling(ref, { label, root, comment }, out) {
	const closed = closeFiledIssue(ref, { comment, root });
	if (closed.ok) {
		if (!closed.already) out.closed.push(`#${closed.number}`);
		return true;
	}
	out.failed.push(
		`${ref}: ${label} is gone, but its orphaned-edit filing did not close (${closed.why}) — close it by hand`,
	);
	return closed.kind === "no-issue";
}

/** @param {string} root @param {string} common @param {Reaped} out */
function closeGoneFilings(root, common, out) {
	for (const label of readFiledWorktrees(common)) {
		const dir = path.resolve(root, label);
		const comment = buildGoneComment(dir, label);
		if (comment === null || fs.existsSync(dir)) continue;
		for (const ref of readWorktreeRefs(common, label))
			if (closeGoneFiling(ref, { label, root, comment }, out))
				dropWorktreeFiling(common, label, ref);
	}
}

/** @param {string} root @returns {string[]} */
function prune(root) {
	const r = spawnGitSync(["worktree", "prune", "--verbose"], {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: GIT_TIMEOUT_MS,
	});
	if (r.error) throw r.error;
	if (r.status !== 0)
		throw new Error(`git worktree prune exited ${r.status}: ${r.stderr}`);
	const removing = /^Removing worktrees\/([^:]+):/gm;
	return [...`${r.stdout}${r.stderr}`.matchAll(removing)].map((m) =>
		requiredGroup(m, 1, removing),
	);
}

/**
 * @param {string} cwd
 * @returns {Reaped | { busy: number | null }}
 */
function reap(cwd) {
	const now = Date.now();
	const root = rootOf(cwd);
	const common = gitCommonDirOrThrow(root, { timeout: GIT_TIMEOUT_MS });
	const lock = pidLock(path.join(common, "wfc-reap.pid"), REAP_HOLDERS);
	if (!lock.acquire()) return { busy: lock.holder() };
	try {
		/** @type {Reaped} */
		const out = {
			removed: [],
			archived: [],
			unfinished: [],
			unregistered: [],
			pruned: [],
			strays: [],
			stores: [],
			landerRemoved: [],
			landerKept: [],
			landerRefs: [],
			closed: [],
			failed: [],
			fetchFailed: null,
			pressure: null,
		};
		const record = path.join(common, REAPED_RECORD);
		try {
			fetchShared(root);
		} catch (err) {
			out.fetchFailed = caught(err).message.trim();
		}
		out.pruned = prune(root);
		const cwds = readProcesses().map((p) => deref(p.cwd));
		sweepLanderTrees(root, cwds, out);
		const base = path.join(root, WORKTREES);
		if (!fs.existsSync(base)) {
			closeGoneFilings(root, common, out);
			return out;
		}
		const pass = { now, cwds, record, common };
		const standing = reapWorktrees(root, pass, out);
		sweepSnapshots(root, standing, out);
		closeGoneFilings(root, common, out);
		reapStrays(base, standing, pass, out);
		reapStores(root, standing, now, out);
		return out;
	} finally {
		lock.release();
	}
}

/** @param {UnfinishedTree} t */
const reportOf = (t) =>
	JSON.stringify([t.dirty, t.unlanded, t.last, t.filed, t.unread !== null]);

// workflow-core#7438
/**
 * @param {Pick<Reaped, "unfinished" | "landerKept">} trees
 * @param {Record<string, string>} reported
 */
function selectChanged({ unfinished, landerKept }, reported) {
	/** @type {Record<string, string>} */
	const next = {};
	for (const t of unfinished) next[t.dir] = reportOf(t);
	for (const t of landerKept) next[t.dir] = t.why;
	return {
		unfinished: unfinished.filter((t) => reported[t.dir] !== next[t.dir]),
		landerKept: landerKept.filter((t) => reported[t.dir] !== next[t.dir]),
		cleared: Object.keys(reported).filter((dir) => !(dir in next)),
		reported: next,
	};
}

/** @param {string} cwd */
const reportedRecordOf = (cwd) =>
	path.join(
		gitCommonDirOrThrow(rootOf(cwd), { timeout: GIT_TIMEOUT_MS }),
		REPORTED_RECORD,
	);

/**
 * @param {string} file
 * @returns {{ reported: Record<string, string>, unreadable: string | null }}
 */
function readReported(file) {
	const read = readText(file);
	if (read.state === "absent") return { reported: {}, unreadable: null };
	try {
		if (read.state === "unreadable") throw read.error;
		return { reported: stringRecord(JSON.parse(read.data)), unreadable: null };
	} catch (err) {
		return { reported: {}, unreadable: caught(err).message };
	}
}

/** @param {string} file @param {Record<string, string>} reported */
const writeReported = (file, reported) =>
	writeFileAtomic(file, `${JSON.stringify(reported)}\n`);

module.exports = {
	prune,
	reap,
	readReaped,
	readReported,
	readStranded,
	RestoreError,
	buildRestoreSteps,
	renderSteps,
	restoreStranded,
	reportedRecordOf,
	selectChanged,
	writeReported,
	REAPED_RECORD,
	writeHolder,
};
