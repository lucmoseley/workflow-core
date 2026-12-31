const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { paths } = require("./arbiter-core.js");
const { caught, orFallback } = require("./caught.js");
const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");
const { readCommonFields } = require("./commit-run-fields.mts");
const { appendRun, readHandedHookRow } = require("./commit-runs.mts");
const { hookMs, readTracedHooks, traceTo } = require("./hook-trace.mts");
const { readCommitOrBroken } = require("./commit-sha.js");
const { readInProgress } = require("./commit-in-progress.js");
const {
	adminDirOf,
	CheckoutError,
	fetchShared,
	git,
	readProcesses,
	readWorktreesOrThrow,
	rootOf,
} = require("./checkout-repo.js");
const { buildCutCommand } = require("./cutover.js");
const { attach } = require("./dep-store.js");
const { deref } = require("./deref.js");
const {
	GIT_TIMEOUT_MS,
	gitCommonDirOrThrow,
	gitOrNull,
	scrubbedGitEnv,
	spawnGitSync,
} = require("./git.js");
const { gitTopLevel } = require("./host-root.js");
const {
	createIsolated,
	removeIsolated,
	sweepIsolated,
} = require("./isolated-worktree.js");
const { relativeUnder } = require("./is-under.mts");
const { readPreCommitHook, runRangeHook } = require("./range-hook.mts");
const { ANCHORS } = require("./registry-anchors-file.js");
const { MOVED, MOVED_LINE } = require("./land-refusal.js");
const { short } = require("./lander-git.js");
const {
	collapseDoubledDecisions,
	settleRulingsConflicts,
} = require("./rulings-merge.mts");
const { shellQuote } = require("./sh-quote.mts");
const { runStartLander } = require("./lander-start.js");
const {
	isSpikeBranch,
	ownQueueRef,
	pushedRef,
	REMOTE,
	VERIFIED_REF,
} = require("./landing-refs.js");
const {
	isPushFaultText,
	REMOTE_TRIES,
	remoteBackoffMs,
} = require("./network-fault.js");
const { scriptPath } = require("./script-path.js");
const { settingsLockout } = require("./settings-lockout.js");
const { readJobCwds, worktreeHolding } = require("./session-worktrees.js");
const { sleepSync } = require("./sleep-sync.mts");
const { trimRun } = require("./trim-run.mts");
const { isSessionWorktreeDir, WORKTREES } = require("./worktree-dirs.js");
const {
	prune,
	readReaped,
	readStranded,
	REAPED_RECORD,
	renderSteps,
	RestoreError,
	restoreStranded,
	writeHolder,
} = require("./worktree-reaper.js");
const { writeFd } = require("./write-fd.js");

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// workflow-core#4245 guess
const SLUG_MAX = 40;
// workflow-core#4245 guess
const SUFFIX_BYTES = 3;

/**
 * @param {string} cwd
 * @param {string} name
 * @param {{ noBuild?: boolean, holder?: string | null }} [how]
 * @returns {{ dir: string, head: string, store: string | null, built: boolean }}
 */
function cut(cwd, name, how = {}) {
	if (!NAME.test(name))
		throw new CheckoutError(
			`${JSON.stringify(name)} is no session name: letters, digits, '.', '_' and '-', starting with a letter or digit`,
		);
	const root = rootOf(cwd);
	const dir = path.join(root, WORKTREES, name);
	if (fs.existsSync(dir))
		throw new CheckoutError(
			`${dir} already exists — pick another session name, or resume the session that worktree belongs to`,
		);
	fetchShared(root);
	return addWorktree(root, dir, VERIFIED_REF, how);
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {string} rev
 * @param {{ noBuild?: boolean, holder?: string | null }} [how]
 * @returns {{ dir: string, head: string, store: string | null, built: boolean }}
 */
function addWorktree(root, dir, rev, how = {}) {
	const { holder, ...build } = how;
	fs.mkdirSync(path.dirname(dir), { recursive: true });
	git(["worktree", "add", "--quiet", "--detach", dir, rev], root);
	try {
		if (holder) writeHolder(adminDirOf(dir), holder);
		const head = git(["rev-parse", "HEAD"], dir);
		const { store, built } = attach(dir, build);
		return { dir, head, store, built };
	} catch (err) {
		try {
			git(["worktree", "remove", "--force", dir], root);
		} catch (removeErr) {
			throw new Error(
				`${caught(err).message}; and the half-cut worktree would not go (${caught(removeErr).message}) — remove it with \`git worktree remove --force ${dir}\``,
				{ cause: removeErr },
			);
		}
		throw err;
	}
}

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ ok: boolean, output: string }}
 */
function gitShown(args, cwd, env) {
	const r = spawnGitSync(args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		...(env ? { env: { ...process.env, ...env } } : {}),
	});
	if (r.error) throw r.error;
	const output = `${r.stdout}${r.stderr}`;
	if (output) writeFd(2, output);
	return { ok: r.status === 0, output };
}

/**
 * @param {string} a
 * @param {string} b
 * @param {string} cwd
 */
const isAncestor = (a, b, cwd) =>
	spawnGitSync(["merge-base", "--is-ancestor", a, b], {
		cwd,
		stdio: "ignore",
		timeout: GIT_TIMEOUT_MS,
	}).status === 0;

/**
 * @param {string} root
 * @param {string} dir
 * @returns {string}
 */
function startLanderFor(root, dir) {
	const own = path.join(__dirname, "..", "start-lander.js");
	const inTree = relativeUnder(dir, own);
	const script = inTree === null ? own : path.join(root, inTree);
	try {
		const r = runStartLander(root, { script });
		return r.ok
			? r.line
			: `the lander did not start (${r.line}) — run \`node ${script}\``;
	} catch (err) {
		return `the lander did not start (${caught(err).message}) — run \`node ${script}\``;
	}
}

/**
 * @param {string} dir
 * @param {string} root
 */
function refuseUnlandable(dir, root) {
	if (dir === root)
		throw new CheckoutError(
			`the main checkout is never landed from — land from your session worktree, or cut one with ${buildCutCommand()}`,
		);
	const branch = gitOrNull(["symbolic-ref", "--short", "-q", "HEAD"], {
		cwd: dir,
		timeout: GIT_TIMEOUT_MS,
	})?.trim();
	if (branch && isSpikeBranch(branch))
		throw new CheckoutError(
			`${branch} is a spike branch, which is never merged, so it is never landed — push it with \`git push origin ${shellQuote(branch)}\` instead`,
		);
	if (isMerging(dir))
		throw new CheckoutError(
			"a merge is in progress in this worktree — resolve it and `git commit`, or `git merge --abort`, then land again",
		);
	const dirty = git(["diff", "--name-only", "HEAD"], dir);
	if (dirty)
		throw new CheckoutError(
			`uncommitted changes to ${dirty.split("\n").join(", ")} would not land — commit them, or set them aside, then land again`,
		);
}

/** @param {string} dir */
function isMerging(dir) {
	const r = readInProgress(dir);
	if (!r.ok) throw new CheckoutError(r.why);
	return r.operations.some((e) => e.operation === "merge");
}

/**
 * @typedef {{ at: string, guards: string[] }} Review
 */

/**
 * @param {string} dir
 * @param {Review | null} review
 * @param {LandRun} run
 */
// workflow-core#3106 workflow-core#6422 workflow-core#6504
function mergeMain(dir, review, run) {
	const rev = review === null ? VERIFIED_REF : readMainCommit(dir, review.at);
	const named = review === null ? VERIFIED_REF : short(rev);
	const isMerged =
		gitShown(["merge", "--no-commit", "--no-ff", rev], dir).ok ||
		settledRulings(dir);
	if (isMerging(dir)) collapseDoubledDecisions(buildMergingTree(dir));
	if (isMerged) {
		if (review !== null) reanchorMerge(dir, review.guards);
		if (
			gitShown(["commit", "--no-edit"], dir, {
				WFC_HOOK_ROUTE: "land-merge",
				...run.trace?.env,
			}).ok
		)
			return;
	}
	if (!isMerging(dir))
		throw new CheckoutError(
			`git did not start the merge of ${named}, its output above — clear what it names, then land again`,
		);
	const conflicted = git(["diff", "--name-only", "--diff-filter=U"], dir);
	run.row.conflict = conflicted !== "";
	throw new CheckoutError(
		conflicted
			? `merging ${named} conflicts in ${conflicted.split("\n").join(", ")} — resolve them and \`git commit\` (it runs the per-commit gates), or \`git merge --abort\`, then land again`
			: `the merge of ${named} was refused, its output above — fix the finding and \`git commit\` (it runs the per-commit gates), or \`git merge --abort\`, then land again`,
	);
}

/**
 * @param {string} dir
 * @returns {boolean}
 */
function settledRulings(dir) {
	if (!isMerging(dir)) return false;
	const files = git(["diff", "--name-only", "--diff-filter=U"], dir)
		.split("\n")
		.filter(Boolean);
	if (files.length === 0) return false;
	return (
		settleRulingsConflicts(buildMergingTree(dir), files, "theirs").length === 0
	);
}

/** @param {string} dir */
const buildMergingTree = (dir) => ({
	root: dir,
	git: (/** @type {string[]} */ args) => git(args, dir),
});

/**
 * @param {string} dir
 * @param {string} at
 * @returns {string}
 */
function readMainCommit(dir, at) {
	const sha = readCommitOrBroken(at, dir);
	if (!sha || !isAncestor(sha, VERIFIED_REF, dir))
		throw new CheckoutError(
			`--review names ${at}, which is no commit of ${VERIFIED_REF} — name the \`main\` sha the rows were re-read against`,
		);
	if (isAncestor(sha, "HEAD", dir))
		throw new CheckoutError(
			`HEAD holds ${short(sha)} already, so no merge of it is left to re-anchor in — run \`node ${scriptPath("check-guard-registry.js")} --review\` on the rows, commit, then land`,
		);
	return sha;
}

/**
 * @param {string} dir
 * @param {string[]} guards
 */
function reanchorMerge(dir, guards) {
	const r = spawnRaw(
		process.execPath,
		[scriptPath("check-guard-registry.js"), "--review", ...guards],
		{
			cwd: dir,
			env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
			stdio: ["ignore", "pipe", "pipe"],
			timeout: NO_TIMEOUT,
		},
	);
	if (r.error) throw r.error;
	const output = `${r.stdout}${r.stderr}`;
	if (output) writeFd(2, output);
	if (r.status !== 0 || !gitShown(["add", "--", ANCHORS], dir).ok)
		throw new CheckoutError(
			"the re-anchor in the merge was refused, its output above — clear what it names and `git commit`, or `git merge --abort`, then land again",
		);
}

/**
 * @param {string} dir
 * @param {string} root
 * @returns {string}
 */
function queueRefOrRefuse(dir, root) {
	const queue = ownQueueRef(dir, root);
	if (queue === null)
		throw new CheckoutError(
			`${dir} is no session worktree under ${path.join(root, WORKTREES)}/, so it has no queue ref to land through — land from a worktree ${buildCutCommand()} cuts`,
		);
	return queue;
}

/**
 * @typedef {{ row: import("./commit-runs.mts").LandSteps, step: string,
 *   fields: import("./commit-runs.mts").CommonFields | null,
 *   trace: ReturnType<typeof traceTo> | null }} LandRun
 */

/**
 * @template T
 * @param {LandRun} run
 * @param {string} step
 * @param {"fetch_ms" | "merge_ms" | "range_ms" | "push_ms"} field
 * @param {() => T} act
 * @returns {T}
 */
function timed(run, step, field, act) {
	run.step = step;
	const began = Date.now();
	try {
		return act();
	} finally {
		run.row[field] = Date.now() - began;
	}
}

/**
 * @param {string} cwd
 * @param {Review | null} [review]
 * @returns {{ dir: string, queue: string, head: string, merged: boolean, pushed: boolean, rangeMs: number | null, lander: string | null }}
 */
function land(cwd, review = null) {
	const start = new Date();
	const traceDir = orFallback(
		() => fs.mkdtempSync(path.join(os.tmpdir(), "land-run-")),
		null,
	);
	/** @type {LandRun} */
	const run = {
		row: {
			fetch_ms: null,
			merged: false,
			merge_ms: null,
			merge_hook_ms: null,
			conflict: false,
			range_ms: null,
			range_outcome: null,
			range_refusing_row: null,
			range_files: null,
			range_base: null,
			range_head: null,
			range_skipped: null,
			push_ms: null,
			pre_push_ms: null,
		},
		step: "unlandable",
		trace: traceDir === null ? null : traceTo(traceDir),
		fields: orFallback(() => readCommonFields(cwd), null),
	};
	/** @type {string} */
	let outcome = "noop";
	try {
		const made = landSteps(cwd, review, run);
		if (made.pushed) outcome = "pushed";
		return made;
	} catch (e) {
		outcome = `refused:${run.step}`;
		throw e;
	} finally {
		writeLandRow(cwd, start, outcome, run);
		if (traceDir !== null)
			fs.rmSync(traceDir, { recursive: true, force: true });
	}
}

/**
 * @param {string} cwd
 * @param {Date} start
 * @param {string} outcome
 * @param {LandRun} run
 */
function writeLandRow(cwd, start, outcome, run) {
	try {
		const ran = run.trace === null ? [] : readTracedHooks(run.trace.file);
		const end = new Date();
		appendRun(
			paths.commitRunsDir(),
			{
				kind: "land",
				start: start.toISOString(),
				end: end.toISOString(),
				wall_ms: end.getTime() - start.getTime(),
				...(run.fields ?? readCommonFields(cwd)),
				...run.row,
				merge_hook_ms: hookMs(ran, (hook) => hook !== "pre-push"),
				pre_push_ms: hookMs(ran, (hook) => hook === "pre-push"),
				outcome,
			},
			{ write: (text) => writeFd(2, text) },
		);
	} catch (e) {
		writeFd(
			2,
			`session checkout: could not write the land row (${caught(e).message}).\n`,
		);
	}
}

/**
 * @param {string} cwd
 * @param {Review | null} review
 * @param {LandRun} run
 * @returns {{ dir: string, queue: string, head: string, merged: boolean, pushed: boolean, rangeMs: number | null, lander: string | null }}
 */
function landSteps(cwd, review, run) {
	const dir = gitTopLevel(cwd, GIT_TIMEOUT_MS);
	const root = rootOf(dir);
	refuseUnlandable(dir, root);
	run.step = "queue-ref";
	const queue = queueRefOrRefuse(dir, root);
	timed(run, "fetch", "fetch_ms", () => fetchShared(root));
	const pushed = pushedRef({ tree: dir });
	if (
		isAncestor("HEAD", VERIFIED_REF, dir) ||
		(review === null && isAncestor("HEAD", pushed, dir))
	) {
		run.row.range_skipped = true;
		return {
			dir,
			queue,
			head: git(["rev-parse", "HEAD"], dir),
			merged: false,
			pushed: false,
			rangeMs: null,
			lander: null,
		};
	}
	const merged = review !== null || !isAncestor(VERIFIED_REF, "HEAD", dir);
	run.row.merged = merged;
	if (merged)
		timed(run, "merge", "merge_ms", () => mergeMain(dir, review, run));
	const rangeMs = timed(run, "range", "range_ms", () => runRange(dir, run))
		? run.row.range_ms
		: null;
	const head = git(["rev-parse", "HEAD"], dir);
	const push = timed(run, "push", "push_ms", () =>
		pushQueueRef(dir, queue, run.trace?.env ?? {}),
	);
	if (!push.ok && MOVED.test(push.output)) {
		recordMoved(root, dir, push.output);
		throw new CheckoutError(
			`${MOVED_LINE} — merge \`${REMOTE}/${queue}\` into HEAD, then land again`,
		);
	}
	if (push.faulted)
		throw new CheckoutError(
			`the push to ${queue} met a remote fault on all ${REMOTE_TRIES} tries, its output above — nothing in the worktree causes it, so land again later`,
		);
	if (!push.ok)
		throw new CheckoutError(
			`the push to ${queue} was refused, its output above — fix the finding, then land again`,
		);
	return {
		dir,
		queue,
		head,
		merged,
		pushed: true,
		rangeMs,
		lander: startLanderFor(root, dir),
	};
}

const RANGE_RUN_REFUSED = "the range run refused";

const RANGE_REFUSED =
	"nothing was pushed, and any merge commit stays — fix the finding, commit, then land again";

/**
 * @param {string} dir
 * @param {LandRun} run
 * @returns {boolean}
 */
function runRange(dir, run) {
	const base = git(["merge-base", "HEAD", VERIFIED_REF], dir);
	const tree = git(["rev-parse", "HEAD^{tree}"], dir);
	Object.assign(run.row, {
		range_skipped: false,
		range_base: base,
		range_head: git(["rev-parse", "HEAD"], dir),
	});
	/** @param {import("./commit-runs.mts").RangeOutcome} outcome */
	const ended = (outcome) => {
		run.row.range_outcome = outcome;
	};
	sweepIsolated(dir, {});
	const made = createIsolated(dir, { head: base, tree });
	if (made.dir === null) {
		ended("unbuilt");
		throw new CheckoutError(
			`${RANGE_RUN_REFUSED}: it could not build its worktree (${made.error.trim()}), so ${RANGE_REFUSED}`,
		);
	}
	const rowFile = path.join(
		os.tmpdir(),
		`range-hook-row-${crypto.randomUUID()}.json`,
	);
	try {
		const { hook, executable } = readPreCommitHook(made.dir);
		if (!executable) {
			ended("no-hook");
			writeFd(
				2,
				`session checkout: no executable ${hook}, so the range run judged nothing, as a commit here judges nothing\n`,
			);
			return false;
		}
		writeFd(
			2,
			`session checkout: the range run — every content gate over ${short(base)}..HEAD, in ${made.dir}\n`,
		);
		const r = runRangeHook(
			hook,
			made.dir,
			{
				...scrubbedGitEnv(process.env),
				CLAUDE_PROJECT_DIR: made.dir,
				WFC_HOOK_ROUTE: "range-run",
				WFC_HOOK_ROW_INTO: rowFile,
			},
			2,
		);
		keepRangeHookRow(rowFile, run);
		if (r.error || r.status === null) {
			ended("no-verdict");
			throw new CheckoutError(
				`${RANGE_RUN_REFUSED}: its hook ${hook} did not run to a verdict (${r.error?.message ?? `killed by ${r.signal}`}), so ${RANGE_REFUSED}`,
			);
		}
		if (r.status !== 0) {
			ended("refused");
			throw new CheckoutError(
				`${RANGE_RUN_REFUSED} this ticket's merged tree (exit ${r.status}), its output above — ${RANGE_REFUSED}`,
			);
		}
		ended("passed");
		return true;
	} finally {
		removeIsolated(dir, made.dir, {});
	}
}

/**
 * @param {string} file
 * @param {LandRun} run
 */
function keepRangeHookRow(file, run) {
	/** @param {string} text */
	const write = (text) => writeFd(2, text);
	const row = readHandedHookRow(file, write);
	fs.rmSync(file, { force: true });
	if (row === null) return;
	run.row.range_refusing_row = row.refusing_row;
	run.row.range_files = row.files;
	appendRun(paths.commitRunsDir(), { ...row, ...run.fields }, { write });
}

/**
 * @param {string} dir
 * @param {string} queue
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ ok: boolean, output: string, faulted: boolean }}
 */
function pushQueueRef(dir, queue, env) {
	for (let attempt = 1; ; attempt++) {
		const push = gitShown(
			["push", REMOTE, `HEAD:refs/heads/${queue}`],
			dir,
			env,
		);
		const faulted = !push.ok && isPushFaultText(push.output);
		if (!faulted || attempt >= REMOTE_TRIES) return { ...push, faulted };
		const ms = remoteBackoffMs(attempt);
		writeFd(
			2,
			`session checkout: the push to ${queue} met a remote fault, retrying in ${Math.round(ms / 1000)} s\n`,
		);
		sleepSync(ms);
	}
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {string} output
 */
function recordMoved(root, dir, output) {
	try {
		fetchShared(root);
	} catch (err) {
		writeFd(
			2,
			`session checkout: queue refs not re-fetched, so the divergence row's behind is a lower bound (${caught(err).message})\n`,
		);
	}
	try {
		const { landRow } = require("./divergence-row.js");
		const { appendRow, buildHostPorts } = require("./divergence-row-host.js");
		appendRow(landRow(dir, output, buildHostPorts(process.env)));
	} catch (err) {
		writeFd(
			2,
			`session checkout: divergence row not recorded (${caught(err).message})\n`,
		);
	}
}

/**
 * @param {string} prompt
 * @returns {string}
 */
function buildSessionName(prompt) {
	const dashed = prompt
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.slice(0, SLUG_MAX);
	const slug = trimRun(dashed, "-");
	return `${slug || "session"}-${crypto.randomBytes(SUFFIX_BYTES).toString("hex")}`;
}

/**
 * @param {string} cwd
 * @param {string} prompt
 * @param {{ noBuild?: boolean, into?: string }} [how]
 * @returns {string}
 */
function launchDir(cwd, prompt, how = {}) {
	const root = rootOf(cwd);
	const { into, ...build } = how;
	if (into !== undefined) return launchInto(root, into, build);
	return cut(root, buildSessionName(prompt), build).dir;
}

/**
 * @param {string} root
 * @param {string} into
 * @param {{ noBuild?: boolean }} how
 * @returns {string}
 */
function launchInto(root, into, how) {
	const dir = deref(path.resolve(into));
	if (
		!isSessionWorktreeDir(root, dir) ||
		!readWorktreesOrThrow(root).includes(dir)
	)
		throw new CheckoutError(
			`${dir} is no session worktree of ${root} — name a directory \`git worktree list\` shows under ${path.join(root, WORKTREES)}`,
		);
	if (!fs.existsSync(dir))
		throw new CheckoutError(
			`${dir} is registered but gone — \`node ${scriptPath("session-checkout.js")} reopen <job-id>\` rebuilds a reaped one`, // ruling:R7738-780
		);
	const holders = readProcesses().filter((p) =>
		worktreeHolding(deref(p.cwd), [dir]),
	);
	if (holders.length > 0)
		throw new CheckoutError(
			`a live process still works in ${dir} (pid ${holders.map((p) => p.pid).join(", ")}) — stop the session that holds it first, or launch from outside it`,
		);
	refuseLockout(dir);
	attach(dir, how);
	return dir;
}

/** @param {string} dir */
function refuseLockout(dir) {
	const why = settingsLockout(dir);
	if (why !== null) throw new CheckoutError(why);
}

/**
 * @param {string} cwd
 * @param {string} id
 * @returns {{ dir: string, seat: string, outcome: "standing" | "rebuilt" | "rebuilt with changes" }}
 */
function reopen(cwd, id) {
	const root = rootOf(cwd);
	const common = gitCommonDirOrThrow(root, { timeout: GIT_TIMEOUT_MS });
	const reaped = readReaped(path.join(common, REAPED_RECORD), id);
	const { jobs, unread } = readJobCwds();
	const job = jobs
		.filter((j) => j.id === id)
		.sort((a, b) => b.at - a.at)
		.at(0);
	/** @type {{ seat: string, dir: string } | null} */
	let found = null;
	if (reaped) found = { seat: job?.seat ?? reaped.seat, dir: reaped.path };
	else if (job) found = { seat: job.seat, dir: job.cwd };
	if (found === null)
		throw new CheckoutError(
			unread.length > 0
				? `no readable seat holds job ${id} and the reaper recorded no worktree for it, but these would not read: ${unread.join("; ")} — fix their access and retry`
				: `no seat holds job ${id} and the reaper recorded no worktree for it — check the id against \`claude agents\``,
		);
	const { seat, dir } = found;
	if (fs.existsSync(dir)) {
		refuseLockout(dir);
		return { dir, seat, outcome: "standing" };
	}
	if (!reaped)
		throw new CheckoutError(
			`job ${id}'s directory ${dir} is gone and the reaper recorded no sha for it, so nothing can rebuild it`,
		);
	prune(root);
	addWorktree(root, dir, reaped.head);
	const outcome = restoreSaved(dir, readStranded(common, reaped));
	refuseLockout(dir);
	return { dir, seat, outcome };
}

/**
 * @param {string} dir
 * @param {import("./worktree-reaper.js").SavedChanges | null} saved
 * @returns {"rebuilt" | "rebuilt with changes"}
 */
function restoreSaved(dir, saved) {
	if (!saved) return "rebuilt";
	try {
		return restoreStranded(dir, saved).length > 0
			? "rebuilt with changes"
			: "rebuilt";
	} catch (err) {
		if (!(err instanceof RestoreError)) throw err;
		throw new CheckoutError(
			`rebuilt ${dir}, but the uncommitted changes the reaper archived would not go back (${err.message}) — restore them with \`${renderSteps(err.unrestored)}\`, then reopen again to attach`,
			{ cause: err },
		);
	}
}

module.exports = { cut, land, launchDir, reopen };
