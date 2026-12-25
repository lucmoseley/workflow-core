const fs = require("node:fs");
const path = require("node:path");
const { newFaultItems } = require("./fault-diff.js");
const { PROFILES } = require("./fault-profiles.js");
const { now } = require("./check.js");
const { caught, parseErrorText } = require("./caught.js");
const { spawnOrThrow, spawnRaw } = require("./child-spawn.js");
const { gitCommonDirOrThrow } = require("./git.js");
const { asObject, isStrings } = require("./json-shape.mts");
const { readJsonl } = require("./jsonl.js");
const { settleRulingsConflicts } = require("./rulings-merge.mts");
const { noop } = require("./noop.js");
const { readPreCommitHook } = require("./range-hook.mts");
const { writeFd } = require("./write-fd.js");
const { ghJson } = require("./gh.js");
const { PushRefused } = require("./network-fault.js");
const {
	HOOK_GRACE_MS,
	KILLED_EXIT,
	RUN_BUDGETED,
	TIMEOUT_EXIT,
	isRunnerFailure,
} = require("./run-budgeted.js");
const {
	GATED_COMMIT_TIMEOUT_MS,
	LANDER_GIT_TIMEOUT_MS,
	createRemoteRef,
	deleteRemoteRef,
	isAbsorbedOn,
	isAncestor,
	isTwinnedOn,
	parseGateRefusal,
	parseRefusal,
	pushRemote,
	readCodeDiffId,
	readConflictedFiles,
	readGit,
	readRemoteHeads,
	relandedBy,
	relandsGraph,
	short,
	withThrowawayTree,
} = require("./lander-git.js");
const { hasLanderCode } = require("./lander-code.js");
const {
	DROPPED_PREFIX,
	isQueueHead,
	queueBranch,
	queueHead,
	queueNameOf,
	QUEUE_HEADS,
	QUEUE_REFSPEC,
	REMOTE,
	trackingRefspec,
	VERIFIED_BRANCH,
} = require("./landing-refs.js");
const {
	logQueueEvent,
	queueLogFile,
	readEnqueueTimes,
	readNewestEvent,
} = require("./queue-log.js");
const {
	TransientFault,
	fileSetKey,
	mergedAlone,
} = require("./queue-lander.js");
const { linkedIgnorePatterns } = require("./isolated-worktree.js");
const { REGENERATED_FILES } = require("./regenerated-files.js");
const { ANCHORS, LIBRARY_REANCHOR } = require("./registry-anchors-file.js");
const { SURFACE_ANCHORS } = require("./surface-anchors-file.mts");
const { parseFailsOpen } = require("./census-fails-open-issue.mts");
const { DAY_MS, appendRetained } = require("./retained-jsonl.js");
const { parseVerdict } = require("./lander-records.js");
const { isCoreHost } = require("./plugin-state.js");
const { CoreUnresolved, resolveTreeCore } = require("./tree-core.js");
const { readTrackerRemotes } = require("./tracker-remotes.js");
const { resolveKey } = require("./workflow-core-config.js");

const REGISTRY_PROFILE = (() => {
	const profile = PROFILES["guard-registry"];
	if (!profile)
		throw new Error("lib/fault-profiles.js carries no guard-registry profile");
	return profile;
})();

// guess, #4485
const VERDICT_RETAIN_MS = 14 * DAY_MS;
const DROPPED_HEADS = `refs/heads/${DROPPED_PREFIX}`;
const REMOTE_REJECTED = /^ ! \[remote rejected\].*/m;
const REJECTED_REF = /^ ! \[(?:remote )?rejected\]\s+\S+ -> (\S+) /gm;
// guess, #6428
const RULE_SUITE_PERIOD = "hour";
// per_page's maximum: https://docs.github.com/en/rest/repos/rule-suites
const RULE_SUITE_PAGE = 100;
const BROKEN_OBJECT =
	/(?:object file|stored in) \S*?([0-9a-f]{2})\/([0-9a-f]{38,62})\)? is (?:empty|corrupt)/;

const ANCHOR_FILES = [ANCHORS, SURFACE_ANCHORS];
const CENSUS_CHECKER = "scripts/check-instruction-surface.js";
const REGISTRY_CHECKER = "scripts/check-guard-registry.js";

/** @typedef {"merge" | "batch" | "tested" | "all"} GateSet */

/**
 * @param {ReturnType<typeof spawnRaw>} r
 * @param {readonly number[]} [passing]
 * @returns {string | null}
 */
function childFault(r, passing = [0]) {
	if (r.error) return `did not finish (${r.error.message})`;
	if (r.signal !== null) return `was killed by ${r.signal}`;
	return passing.includes(r.status ?? -1) ? null : `exited ${r.status}`;
}

// guess, #5308
const PIPE_CLOSE_MARGIN_MS = 10_000;

class GateTimeout extends Error {}

/**
 * @typedef {import("./queue-lander.js").Verdict} Verdict
 * @typedef {import("./lander-records.js").Member} Member
 * @typedef {import("./queue-lander.js").MergeResult} MergeResult
 * @typedef {import("./queue-lander.js").MergeOptions} MergeOptions
 * @typedef {import("./queue-lander.js").QueueGit} QueueGit
 * @typedef {import("./queue-lander.js").RuleFailure} RuleFailure
 * @typedef {import("./queue-lander.js").QueueRef} QueueRef
 * @typedef {import("./queue-lander.js").VerdictLedger} VerdictLedger
 * @typedef {import("./queue-lander.js").RefusedRecord} RefusedRecord
 * @typedef {import("./queue-lander.js").DroppedRef} DroppedRef
 * @typedef {import("./queue-lander.js").TrackerDroppedRef} TrackerDroppedRef
 * @typedef {import("./queue-lander.js").QueueLanderDeps} QueueLanderDeps
 * @typedef {import("./regenerated-files.js").Regenerated} Regenerated
 * @typedef {{dir: string, inTree: (args: string[], timeout?: number) => string,
 *   gates: (set: "merge") => void}} MergeTree
 * @typedef {Omit<MergeTree, "gates"> & {gates: (set: GateSet) => void,
 *   gateCopy: (rel: string) => string}} GatedTree
 */

/**
 * @param {ReturnType<typeof spawnRaw>} r
 * @param {string} sha
 * @param {number} timeoutMs
 * @returns {Record<string, unknown> | null}
 */
function readEnvelope(r, sha, timeoutMs) {
	const over = `check-guard-registry.js over ${short(sha)}`;
	if (caught(r.error).code === "ETIMEDOUT")
		throw new TransientFault(`${over} timed out after ${timeoutMs / 1000} s`, {
			cause: r.error,
		});
	/** @type {Record<string, unknown>} */
	let envelope;
	try {
		const parsed = asObject(JSON.parse(r.stdout));
		if (parsed === null) throw new Error("its envelope is not a JSON object");
		envelope = parsed;
	} catch (err) {
		const last = (r.stderr || r.error?.message || "").trim().split("\n").at(-1);
		throw new Error(
			`${over} gave no --json envelope (exit ${r.status}): ${last}`,
			{
				cause: err,
			},
		);
	}
	if (envelope.outcome === "SKIP") {
		writeFd(
			2,
			`queue-lander: ${over} skipped, so no guard-registry fault was judged: ${envelope.summary}\n`,
		);
		return null;
	}
	if (envelope.outcome === "BROKEN")
		throw new Error(`${over} could not judge it: ${envelope.summary}`);
	return envelope;
}

/**
 * @param {string} head
 * @param {Member} m
 */
const memberMergeKey = (head, m) => `${head} ${m.name} ${m.sha}`;

/**
 * #7080
 * @param {{members: readonly Member[], lastStacked: Member|undefined}} stack
 * @param {() => void} reset
 * @param {(m: Member) => MergeResult|null} mergeOne
 * @param {(m: Member) => MergeResult|null} tryAlone
 * @returns {{failed: MergeResult|null, alone: MergeResult|null,
 *   deferred: readonly Member[], last: Member|undefined}}
 */
function stackMembers({ members, lastStacked }, reset, mergeOne, tryAlone) {
	/** @type {Member[]} */
	const deferred = [];
	let last = lastStacked;
	/** @type {{member: Member, failed: MergeResult, alone: MergeResult}|null} */
	let first = null;
	for (const m of members) {
		const failed = mergeOne(m);
		if (!failed) {
			last = m;
			continue;
		}
		reset();
		const alone = tryAlone(m);
		if (alone === null || !mergedAlone(alone))
			return { failed, alone, deferred, last };
		first ??= { member: m, failed, alone };
		deferred.push(m);
	}
	if (first === null || last !== undefined)
		return { failed: null, alone: null, deferred, last };
	const { member, failed, alone } = first;
	return {
		failed,
		alone,
		deferred: deferred.filter((m) => m !== member),
		last,
	};
}

/**
 * #6909
 * @param {string} root
 * @param {ReadonlySet<string>} derived
 * @param {() => void} beat
 * @returns {(sha: string, of: string) => string|null}
 */
function carriageReader(root, derived, beat) {
	/** @type {Map<string, import("./lander-git.js").RelandsGraph>} */
	const graphs = new Map();
	/** @param {string} of */
	const graphOf = (of) => {
		const known = graphs.get(of);
		if (known !== undefined) return known;
		beat();
		const built = relandsGraph(root, of);
		graphs.set(of, built);
		return built;
	};
	return (sha, of) => {
		if (isTwinnedOn(root, sha, of))
			return "each dropped commit has a patch twin there";
		if (isAbsorbedOn(root, sha, of, derived))
			return "merging the dropped tip there changes only derived files";
		const reland = relandedBy(root, graphOf(of), sha);
		if (reland === null) return null;
		return reland.direct
			? `a Relands line in ${reland.by} names the dropped tip`
			: `a Relands line in ${reland.by} names ${reland.named}, a re-land carrying the dropped tip`;
	};
}

/**
 * @param {string} root
 * @returns {string[]}
 */
function readOtherTrackerRemotes(root) {
	const tracker = resolveKey("tracker", { root });
	return typeof tracker === "string"
		? readTrackerRemotes(tracker, { cwd: root }).filter((r) => r !== REMOTE)
		: [];
}

/**
 * @param {string} root
 * @param {object} [options]
 * @param {number} [options.mergeTimeoutMs]
 * @param {ReadonlyMap<string, Regenerated>} [options.regenerated]
 * @param {boolean} [options.ciRepeats]
 * @param {number} [options.gateGraceMs]
 * @param {boolean} [options.suiteRepeats]
 * @param {() => void} [options.beat]
 * @param {(api: string) => unknown} [options.readRuleSuite]
 * @param {typeof runHook} [options.runGates]
 * @param {(sha: string, gateCopy?: (rel: string) => string) => Record<string, unknown> | null} [options.readRegistry]
 * @param {() => string[]} [options.loaded]
 * @param {(found: import("./census-fails-open-issue.mts").FailsOpen[], members: string[]) => string[]} [options.failsOpen]
 * @returns {QueueGit}
 */
function queueGit(
	root,
	{
		mergeTimeoutMs = GATED_COMMIT_TIMEOUT_MS,
		regenerated = REGENERATED_FILES,
		ciRepeats = false,
		suiteRepeats = false,
		gateGraceMs = HOOK_GRACE_MS,
		beat = noop,
		readRuleSuite = (api) => ghJson(["api", api], { cwd: root }),
		runGates = runHook,
		readRegistry: injectedReadRegistry,
		loaded = () => [],
		failsOpen = () => [],
	} = {},
) {
	const batchSet = batchGateSet(ciRepeats, suiteRepeats);
	const readRegistry = injectedReadRegistry ?? readCheckerRegistry;
	const derived = new Set([...regenerated.keys(), ...ANCHOR_FILES]);
	const carriageOf = carriageReader(root, derived, beat);
	/** @type {Map<string, string>} #7253 */
	const memberMerges = new Map();
	/**
	 * @param {string} dir
	 * @returns {(rel: string) => string}
	 */
	const gateCopies = (dir) => {
		/** @type {string | undefined} */
		let core;
		return (rel) => {
			core ??= isCoreHost(dir) ? dir : resolveCoreOf(dir);
			return path.join(core, rel);
		};
	};
	/** @param {string} dir */
	const resolveCoreOf = (dir) => {
		try {
			return resolveTreeCore(dir, mergeTimeoutMs);
		} catch (err) {
			if (caught(err).code !== "ETIMEDOUT") throw err;
			throw new TransientFault(
				`resolving its tree's workflow-core timed out after ${mergeTimeoutMs / 1000} s`,
				{ cause: err },
			);
		}
	};
	const fetchSpecs = [
		trackingRefspec(VERIFIED_BRANCH),
		QUEUE_REFSPEC,
		`+${DROPPED_HEADS}*:refs/remotes/${REMOTE}/${DROPPED_PREFIX}*`,
	];
	/**
	 * @template T
	 * @param {() => T} call
	 * @returns {T}
	 */
	const repairing = (call) => {
		try {
			return call();
		} catch (err) {
			const broken = BROKEN_OBJECT.exec(String(caught(err).stderr ?? ""));
			if (!broken) throw err;
			const common = gitCommonDirOrThrow(root, {
				timeout: LANDER_GIT_TIMEOUT_MS,
			});
			fs.rmSync(
				path.resolve(root, common, "objects", broken[1] ?? "", broken[2] ?? ""),
				{ force: true },
			);
			git(["fetch", "--quiet", REMOTE, ...fetchSpecs]);
			throw new TransientFault(
				`a broken git object, removed and fetched again: ${parseRefusal(parseErrorText(err))}`,
				{ cause: err },
			);
		}
	};
	/** @param {string[]} args */
	const git = (args) => {
		beat();
		return readGit(root, args);
	};
	/** @type {TrackerDroppedRef[]|null} */
	let trackerDropped = null;
	// #5539
	const readTrackerDropped = () => {
		beat();
		trackerDropped ??= readOtherTrackerRemotes(root).flatMap((r) =>
			git(["ls-remote", r, `${DROPPED_HEADS}*`])
				.split("\n")
				.filter(Boolean)
				.map((line) => {
					const [sha = "", ref = ""] = line.split("\t");
					return { ref: ref.slice("refs/heads/".length), sha, remote: r };
				}),
		);
		return trackerDropped;
	};
	/** @param {string[]} shas @returns {Map<string, number>} */
	const committedAt = (shas) => {
		if (shas.length === 0) return new Map();
		const printed = git([
			"log",
			"--no-walk=unsorted",
			"--format=%H %ct",
			...shas,
		]);
		return new Map(
			printed
				.split("\n")
				.filter(Boolean)
				.map((line) => {
					const [sha = "", at = ""] = line.split(" ");
					return [sha, Number(at) * 1000];
				}),
		);
	};
	return {
		refs: () =>
			repairing(() => {
				const mainRef = `refs/heads/${VERIFIED_BRANCH}`;
				const heads = readRemoteHeads(
					root,
					[mainRef, `${QUEUE_HEADS}*`, `${DROPPED_HEADS}*`],
					() => fetchSpecs,
				);
				const listed = [...heads].flatMap(([ref, sha]) =>
					isQueueHead(ref) ? [{ ref, sha }] : [],
				);
				const enqueued = readEnqueueTimes(queueLogFile(root));
				const times = committedAt(
					listed
						.filter((r) => enqueued(r.ref, r.sha) === null)
						.map((r) => r.sha),
				);
				/** @type {QueueRef[]} */
				const queue = listed.map(({ ref, sha }) => {
					const pushedAt = enqueued(ref, sha) ?? times.get(sha);
					if (pushedAt === undefined || !Number.isFinite(pushedAt))
						throw new Error(`git log printed no committer time for ${sha}`);
					return { name: queueNameOf(ref), sha, pushedAt };
				});
				/** @type {DroppedRef[]} */
				const dropped = [...heads].flatMap(([ref, sha]) =>
					ref.startsWith(DROPPED_HEADS)
						? [{ ref: ref.slice("refs/heads/".length), sha }]
						: [],
				);
				return {
					main: heads.get(mainRef) ?? null,
					queue,
					dropped,
					trackerDropped: readTrackerDropped(),
				};
			}),
		mergeMembers: (onto, members, { fresh = false, started, defer } = {}) =>
			repairing(() => {
				const [lone] = members;
				const landed =
					members.length === 1 && lone && !fresh
						? onAncestor(onto, lone, started)
						: null;
				if (landed) return { result: landed, deferred: [], alone: null };
				const {
					result: whole,
					byMember,
					deferred,
					alone,
				} = mergeGated(onto, members, started, aloneFor(defer));
				const names = deferred.map((m) => m.name);
				if (whole.kind !== "refused" || byMember || members.length === 1)
					return { result: whole, deferred: names, alone };
				const stacked = members.filter((x) => !deferred.includes(x));
				return {
					result: firstAloneFailure(onto, stacked) ?? whole,
					deferred: names,
					alone: null,
				};
			}),
		pushMain(sha, leases) {
			const leasing = leases.flatMap((l) => {
				const ref = `refs/heads/${queueBranch(l.name)}`;
				return [`--force-with-lease=${ref}:${l.sha}`, `${l.sha}:${ref}`];
			});
			try {
				pushRemote(root, [
					"--atomic",
					...leasing,
					`${sha}:refs/heads/${VERIFIED_BRANCH}`,
				]);
				return { kind: "pushed" };
			} catch (err) {
				if (!(err instanceof PushRefused)) throw err;
				const stderr = String(err.stderr ?? "");
				const rejected = new Set(
					[...stderr.matchAll(REJECTED_REF)].map((m) => m[1]),
				);
				const lost = leases
					.filter((l) => rejected.has(queueBranch(l.name)))
					.map((l) => l.name);
				if (lost.length > 0) return { kind: "lease-lost", names: lost };
				const refused = REMOTE_REJECTED.exec(stderr);
				if (refused === null) throw err;
				return { kind: "refused", line: refused[0].trim() };
			}
		},
		ruleFailures: (sha) => readRuleFailures(readRuleSuite, root, sha),
		isAncestor: (sha, of) => isAncestor(root, sha, of),
		hasLanderCode: (sha, of) => {
			beat();
			return hasLanderCode(root, sha, of, loaded());
		},
		carriageOf,
		codeDiffId: (sha, of) => readCodeDiffId(root, sha, of, derived),
		deleteRef: (branch, sha, remote) => {
			const outcome = deleteRemoteRef(root, branch, sha, remote);
			if (outcome !== "moved" && trackerDropped !== null)
				trackerDropped = trackerDropped.filter(
					(r) => !(r.ref === branch && r.sha === sha && r.remote === remote),
				);
			return outcome;
		},
		createRef: (branch, sha) => createRemoteRef(root, branch, sha),
	};

	/**
	 * @param {MergeOptions["defer"]} defer
	 * @returns {(m: Member) => MergeResult|null}
	 */
	function aloneFor(defer) {
		return (m) =>
			defer?.names.includes(m.name)
				? (onAncestor(defer.onto, m) ?? mergeGated(defer.onto, [m]).result)
				: null;
	}

	/**
	 * @param {string} onto
	 * @param {readonly Member[]} members
	 * @returns {MergeResult|null}
	 */
	function firstAloneFailure(onto, members) {
		for (const m of members) {
			const { result } = mergeGated(onto, [m]);
			if (result.kind !== "merged") return result;
		}
		return null;
	}

	/**
	 * @param {string} onto
	 * @param {Member} m
	 * @param {(sha: string) => void} [started]
	 * @returns {MergeResult|null}
	 */
	function onAncestor(onto, m, started) {
		if (!isAncestor(root, onto, m.sha)) return null;
		return inMergeTree(m.sha, (tree) =>
			settleTree(onto, tree, { last: m, names: [m.name], started }),
		);
	}

	/**
	 * @template T
	 * @param {string} from
	 * @param {(tree: GatedTree) => T} use
	 * @returns {T}
	 */
	function inMergeTree(from, use) {
		return withThrowawayTree(
			root,
			from,
			{ program: "queue-lander", use: "merge" },
			(dir, unbeaten) =>
				use({
					dir,
					inTree: (args, timeout) => {
						beat();
						return unbeaten(args, timeout);
					},
					gates: hookGates(dir),
					gateCopy: gateCopies(dir),
				}),
		);
	}

	/**
	 * @param {string} onto
	 * @param {GatedTree} tree
	 * @param {{last: Member, names: string[],
	 *   started?: (sha: string) => void}} stack
	 * @returns {MergeResult}
	 */
	function settleTree(
		onto,
		{ dir, inTree, gates, gateCopy },
		{ last, names, started },
	) {
		const readHead = () => inTree(["rev-parse", "HEAD"]).trim();
		// #7253
		const unrendered =
			readHead() !== onto &&
			mergeFailure(last, inTree, () => {
				regenerate(dir, inTree, gateCopy);
				reanchorCensus(dir, { inTree, gateCopy }, names);
				reanchorLibraryMoved(dir, inTree, gateCopy);
			});
		if (unrendered) return unrendered;
		const sha = readHead();
		if (sha === onto) return { kind: "merged", sha };
		if (sha === last.sha)
			return judgeWhole(onto, { kind: "merged", sha }, last, gateCopy);
		if (ciRepeats) started?.(sha);
		return judgeWhole(
			onto,
			batchPass({ onto, sha, last }, inTree, gates),
			last,
			gateCopy,
		);
	}

	/**
	 * @param {string} onto
	 * @param {readonly Member[]} members
	 * @param {(sha: string) => void} [started]
	 * @param {(m: Member) => MergeResult|null} [tryAlone]
	 * @returns {{result: MergeResult, byMember: boolean,
	 *   deferred: readonly Member[], alone: MergeResult|null}}
	 */
	function mergeGated(onto, members, started, tryAlone = () => null) {
		beat();
		const { head: from, reused, rest } = stackedPrefix(onto, members);
		return inMergeTree(from, (tree) => {
			const { dir, inTree, gates } = tree;
			const linked = linkedIgnorePatterns(dir).flatMap((p) => ["-e", p]);
			let head = from;
			const { failed, alone, deferred, last } = stackMembers(
				{ members: rest, lastStacked: reused.at(-1) },
				() => {
					inTree(["reset", "--hard", "--quiet", "HEAD"]);
					inTree(["clean", "-fdq", ...linked]);
				},
				(m) => {
					const refused = mergeFailure(m, inTree, () =>
						mergeMember(m, { dir, inTree, gates }),
					);
					if (refused) return refused;
					const at = inTree(["rev-parse", "HEAD"]).trim();
					memberMerges.set(memberMergeKey(head, m), at);
					head = at;
					return null;
				},
				tryAlone,
			);
			if (failed) return { result: failed, byMember: true, deferred, alone };
			const names = members.map((m) => m.name);
			return {
				result: last
					? settleTree(onto, tree, { last, names, started })
					: { kind: "merged", sha: head },
				byMember: false,
				deferred,
				alone: null,
			};
		});
	}

	/**
	 * @param {string} onto
	 * @param {MergeResult} merged
	 * @param {Member} last
	 * @param {(rel: string) => string} [gateCopy]
	 * @returns {MergeResult}
	 */
	function judgeWhole(onto, merged, last, gateCopy) {
		if (merged.kind !== "merged") return merged;
		/** @type {Record<string, unknown> | null} */
		let tree;
		try {
			tree = readRegistry(merged.sha, gateCopy);
		} catch (err) {
			if (!(err instanceof CoreUnresolved)) throw err;
			return refusedWith(last.name, err);
		}
		const gating = tree ? newFaultItems(tree, {}, REGISTRY_PROFILE) : [];
		if (!tree || gating.length === 0) return merged;
		return judgeGating(onto, { sha: merged.sha, tree, gating }, last);
	}

	/**
	 * @param {string} onto
	 * @param {{sha: string, tree: Record<string, unknown>,
	 *   gating: ReturnType<typeof newFaultItems>}} whole
	 * @param {Member} last
	 * @returns {MergeResult}
	 */
	function judgeGating(onto, { sha, tree, gating }, last) {
		const base = readBaseRegistry(onto);
		const added = base ? newFaultItems(tree, base, REGISTRY_PROFILE) : gating;
		const inherited = gating.filter((f) => !added.includes(f));
		if (added.length > 0)
			return {
				kind: "refused",
				name: last.name,
				reason: `its tree holds guard-registry fault(s) ${short(onto)} does not: ${added.map((f) => f.line).join("; ")}${
					inherited.length > 0
						? `; ${short(onto)} is stale too, and must be re-anchored first: ${inherited.map((f) => f.line).join("; ")}`
						: ""
				}`,
			};
		return {
			kind: "stale-base",
			name: last.name,
			sha,
			onto,
			rows: gating.map((f) => f.line),
		};
	}

	/** @param {string} onto */
	function readBaseRegistry(onto) {
		try {
			return readRegistry(onto);
		} catch (err) {
			if (err instanceof CoreUnresolved) return null;
			throw err;
		}
	}

	/**
	 * @param {string} sha
	 * @param {(rel: string) => string} [gateCopy]
	 * @returns {Record<string, unknown> | null}
	 */
	function readCheckerRegistry(sha, gateCopy) {
		return withThrowawayTree(
			root,
			sha,
			{ program: "queue-lander", use: "registry" },
			(dir) => {
				const checker = (gateCopy ?? gateCopies(dir))(REGISTRY_CHECKER);
				if (!fs.existsSync(checker)) return null;
				beat();
				const r = spawnRaw(
					process.execPath,
					[checker, "--root", dir, "--json"],
					{
						cwd: dir,
						stdio: ["ignore", "pipe", "pipe"],
						timeout: mergeTimeoutMs,
					},
				);
				return readEnvelope(r, sha, mergeTimeoutMs);
			},
		);
	}

	/**
	 * @param {{onto: string, sha: string, last: Member}} batch
	 * @param {(args: string[], timeout?: number) => string} inTree
	 * @param {(set: Exclude<GateSet, "merge">) => void} gates
	 * @returns {MergeResult}
	 */
	function batchPass({ onto, sha, last }, inTree, gates) {
		inTree(["reset", "--quiet", "--soft", onto]);
		const failed = mergeFailure(last, inTree, () => gates(batchSet));
		if (failed) return failed;
		inTree(["reset", "--quiet", "--soft", sha]);
		if (inTree(["diff", "--cached", "--name-only"]).trim() === "")
			return { kind: "merged", sha };
		inTree(
			[
				"-c",
				"core.hooksPath=/dev/null",
				"commit",
				"--quiet",
				"-m",
				"Take the batch's gate fixes",
			],
			mergeTimeoutMs,
		);
		return { kind: "merged", sha: inTree(["rev-parse", "HEAD"]).trim() };
	}

	/**
	 * @param {string} dir
	 * @returns {(set: GateSet) => void}
	 */
	function hookGates(dir) {
		const { hook, executable } = readPreCommitHook(dir, LANDER_GIT_TIMEOUT_MS);
		return (set) => {
			if (!executable) {
				writeFd(
					2,
					`queue-lander: ${hook} is not executable, so no gate ran on this merge\n`,
				);
				return;
			}
			beat();
			runGates(hook, set, {
				dir,
				limitMs: mergeTimeoutMs,
				graceMs: gateGraceMs,
			});
		};
	}

	/**
	 * #7253
	 * @param {string} onto
	 * @param {readonly Member[]} members
	 * @returns {{head: string, reused: readonly Member[],
	 *   rest: readonly Member[]}}
	 */
	function stackedPrefix(onto, members) {
		let head = onto;
		let i = 0;
		for (const m of members) {
			const at = memberMerges.get(memberMergeKey(head, m));
			if (at === undefined) break;
			head = at;
			i++;
		}
		return { head, reused: members.slice(0, i), rest: members.slice(i) };
	}

	/**
	 * @param {Pick<MergeTree, "dir" | "inTree">} tree
	 * @returns {boolean}
	 */
	function settleConflicts({ dir, inTree }) {
		const files = readConflictedFiles(inTree);
		if (files.length === 0) return false;
		// #7822
		const left = settleRulingsConflicts(
			{ root: dir, git: inTree },
			files,
			"ours",
		);
		const isRegenerated = (/** @type {string} */ f) =>
			regenerated.has(f) && changedOnBothSides(inTree, f);
		if (!left.every(isRegenerated)) return false;
		if (left.length > 0) {
			inTree(["checkout", "--ours", "--", ...left]);
			inTree(["add", "--", ...left]);
		}
		return true;
	}

	/**
	 * @param {Member} m
	 * @param {MergeTree} tree
	 */
	function mergeMember(m, { dir, inTree, gates }) {
		try {
			inTree(
				[
					"merge",
					"--no-ff",
					"--no-commit",
					"-m",
					`Merge ${queueBranch(m.name)} at ${short(m.sha)} into the batch`,
					m.sha,
				],
				mergeTimeoutMs,
			);
		} catch (err) {
			if (!settleConflicts({ dir, inTree })) throw err;
		}
		if (!isMerging(inTree)) return;
		gates("merge");
		inTree(
			["-c", "core.hooksPath=/dev/null", "commit", "--no-edit"],
			mergeTimeoutMs,
		);
	}

	/**
	 * @param {string} dir
	 * @param {MergeTree["inTree"]} inTree
	 * @param {(rel: string) => string} gateCopy
	 */
	function regenerate(dir, inTree, gateCopy) {
		for (const [file, { generator }] of regenerated) {
			if (!fs.existsSync(path.join(dir, file))) continue;
			beat();
			const argv = [gateCopy(generator)];
			const said = spawnOrThrow(process.execPath, argv, {
				cwd: dir,
				stdio: ["ignore", "pipe", "pipe"],
				timeout: mergeTimeoutMs,
			});
			if (said) writeFd(2, said);
			inTree(["add", "--", file]);
		}
		if (inTree(["diff", "--cached", "--name-only"]).trim() === "") return;
		inTree(
			[
				"-c",
				"core.hooksPath=/dev/null",
				"commit",
				"--quiet",
				"-m",
				"Regenerate the batch's derived files",
			],
			mergeTimeoutMs,
		);
	}

	/**
	 * @param {string} dir
	 * @param {{ inTree: MergeTree["inTree"], gateCopy: (rel: string) => string }} tree
	 * @param {string[]} members
	 */
	function reanchorCensus(dir, { inTree, gateCopy }, members) {
		if (!fs.existsSync(path.join(dir, SURFACE_ANCHORS))) return;
		const checker = gateCopy(CENSUS_CHECKER);
		if (!fs.existsSync(checker)) return;
		const at = short(inTree(["rev-parse", "HEAD"]).trim());
		const say = (/** @type {string} */ line) =>
			writeFd(2, `queue-lander: ${line}\n`);
		beat();
		const r = spawnRaw(
			process.execPath,
			[checker, "--root", dir, "--reanchor-replayed"],
			{ cwd: dir, stdio: ["ignore", "pipe", "pipe"], timeout: mergeTimeoutMs },
		);
		const failed = childFault(r, [0, 1]);
		const lines = String(r.stderr ?? "")
			.trimEnd()
			.split("\n");
		const said = lines.at(-1)?.trim() ?? "";
		say(
			`census replay at ${at}: ${failed === null ? said : `${failed}, so no row is re-anchored: ${said}`}`,
		);
		for (const line of lines.filter((l) => l.startsWith("  GUARD-")))
			say(line.trim());
		fileFailsOpen(at, parseFailsOpen(lines), members, say);
		if (
			failed !== null ||
			inTree(["status", "--porcelain", "--", SURFACE_ANCHORS]).trim() === ""
		) {
			inTree(["checkout", "--", SURFACE_ANCHORS]);
			return;
		}
		try {
			inTree(["add", "--", SURFACE_ANCHORS]);
			inTree(
				[
					"-c",
					"core.hooksPath=/dev/null",
					"commit",
					"--quiet",
					"-m",
					`Re-anchor census rows whose payloads replay unchanged or reworded at ${at}`,
				],
				mergeTimeoutMs,
			);
		} catch (e) {
			say(
				`census re-anchor at ${at} not committed, so ${SURFACE_ANCHORS} is restored: ${caught(e).message}`,
			);
			inTree(["reset", "--quiet", "--", SURFACE_ANCHORS]);
			inTree(["checkout", "--", SURFACE_ANCHORS]);
		}
	}

	/**
	 * @param {string} at
	 * @param {import("./census-fails-open-issue.mts").FailsOpen[]} found
	 * @param {string[]} members
	 * @param {(line: string) => void} say
	 */
	function fileFailsOpen(at, found, members, say) {
		if (found.length === 0) return;
		try {
			for (const line of failsOpen(found, members)) say(line);
		} catch (e) {
			say(
				`census replay at ${at} found ${found.length} row(s) failing open, and filing them failed: ${caught(e).message}`,
			);
		}
	}

	/**
	 * @param {string} dir
	 * @param {MergeTree["inTree"]} inTree
	 * @param {(rel: string) => string} gateCopy
	 */
	function reanchorLibraryMoved(dir, inTree, gateCopy) {
		if (!fs.existsSync(path.join(dir, ANCHORS))) return;
		const checker = gateCopy(REGISTRY_CHECKER);
		if (!fs.existsSync(checker)) return;
		const at = short(inTree(["rev-parse", "HEAD"]).trim());
		const say = (/** @type {string} */ line) =>
			writeFd(
				2,
				`queue-lander: guard-registry library re-anchor at ${at}: ${line}\n`,
			);
		try {
			const said = runLibraryReanchor(checker, dir);
			if (said === null) return;
			say(said);
			commitLibraryReanchor(inTree, at);
		} catch (err) {
			say(`${caught(err).message.split("\n")[0]}, so no row is re-anchored`);
			try {
				inTree(["checkout", "HEAD", "--", ANCHORS]);
			} catch (restore) {
				say(
					`${ANCHORS} not restored: ${caught(restore).message.split("\n")[0]}`,
				);
			}
		}
	}

	/**
	 * @param {string} checker
	 * @param {string} dir
	 * @returns {string | null}
	 */
	function runLibraryReanchor(checker, dir) {
		beat();
		const r = spawnRaw(
			process.execPath,
			[checker, "--root", dir, LIBRARY_REANCHOR],
			{ cwd: dir, stdio: ["ignore", "pipe", "pipe"], timeout: mergeTimeoutMs },
		);
		const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
		if (r.status === 2 && out.includes(`unknown flag: ${LIBRARY_REANCHOR}`))
			return null;
		const said = out.split("\n").at(-1) ?? "";
		const failed = childFault(r);
		if (failed !== null) throw new Error(`${failed}: ${said}`);
		return said;
	}

	/**
	 * @param {MergeTree["inTree"]} inTree
	 * @param {string} at
	 */
	function commitLibraryReanchor(inTree, at) {
		if (inTree(["status", "--porcelain", "--", ANCHORS]).trim() === "") return;
		inTree(["add", "--", ANCHORS]);
		inTree(
			[
				"-c",
				"core.hooksPath=/dev/null",
				"commit",
				"--quiet",
				"-m",
				`Re-anchor guard-registry rows moved only through a library at ${at}`,
				"--",
				ANCHORS,
			],
			mergeTimeoutMs,
		);
	}

	/**
	 * @param {Member} m
	 * @param {(args: string[]) => string} inTree
	 * @param {() => unknown} merge
	 * @returns {MergeResult|null}
	 */
	function mergeFailure(m, inTree, merge) {
		try {
			merge();
			return null;
		} catch (err) {
			if (err instanceof CoreUnresolved) return refusedWith(m.name, err);
			if (!(err instanceof GateTimeout)) return judgeFault(m, inTree, err);
			writeFd(
				2,
				`queue-lander: ${queueBranch(m.name)}'s merge refused: ${parseRefusal(err.message)}\n`,
			);
			return refusedWith(m.name, err);
		}
	}

	/**
	 * @param {Member} m
	 * @param {(args: string[]) => string} inTree
	 * @param {unknown} err
	 * @returns {MergeResult}
	 */
	function judgeFault(m, inTree, err) {
		const e = caught(err);
		if (e.code === "ETIMEDOUT")
			throw new TransientFault(
				`${queueBranch(m.name)}'s merge timed out after ${mergeTimeoutMs / 1000} s`,
				{ cause: err },
			);
		if (e.status === undefined || BROKEN_OBJECT.test(String(e.stderr ?? "")))
			throw err;
		const files = readConflictedFiles(inTree);
		return files.length > 0
			? { kind: "conflict", name: m.name, files }
			: {
					kind: "refused",
					name: m.name,
					reason: parseGateRefusal(parseErrorText(err)),
				};
	}
}

/**
 * @param {string} name
 * @param {Error} err
 * @returns {MergeResult}
 */
const refusedWith = (name, err) => ({
	kind: "refused",
	name,
	reason: err.message,
});

/**
 * @param {boolean} ciRepeats
 * @param {boolean} suiteRepeats
 * @returns {Exclude<GateSet, "merge">}
 */
function batchGateSet(ciRepeats, suiteRepeats) {
	if (ciRepeats) return "batch";
	return suiteRepeats ? "tested" : "all";
}

/**
 * @param {string} hook
 * @param {GateSet} set
 * @param {{dir: string, limitMs: number, graceMs: number}} limits
 */
function runHook(hook, set, { dir, limitMs, graceMs }) {
	const gates = set === "all" ? "" : `${set} `;
	const began = performance.now();
	try {
		const argv = [
			RUN_BUDGETED,
			String(limitMs),
			String(graceMs),
			hook,
			`--gates=${set}`,
		];
		spawnOrThrow(process.execPath, argv, {
			cwd: dir,
			env: { ...process.env, WFC_HOOK_ROUTE: "lander" },
			stdio: ["ignore", "pipe", "pipe"],
			timeout: limitMs + graceMs + PIPE_CLOSE_MARGIN_MS,
		});
	} catch (err) {
		const e = caught(err);
		const r = { status: e.status ?? null, stderr: String(e.stderr ?? "") };
		if (isRunnerFailure(r))
			throw Object.assign(
				new Error(`${hook} did not run: ${parseRefusal(r.stderr)}`, {
					cause: err,
				}),
				{ code: /\bE[A-Z]+\b/.exec(r.stderr)?.[0] },
			);
		const overran =
			e.code === "ETIMEDOUT" ||
			((r.status === TIMEOUT_EXIT || r.status === KILLED_EXIT) &&
				performance.now() - began >= limitMs);
		if (!overran) throw err;
		const output = parseGateRefusal(`${e.stdout ?? ""}\n${r.stderr}`);
		throw new GateTimeout(
			`its ${gates}gates ran past their ${limitMs / 1000} s limit and were ended, every process they started with them; the same gates on this tree run past it again${output === "" ? "" : `:\n${output}`}`,
			{ cause: err },
		);
	}
}

/** @param {(args: string[]) => string} inTree */
const isMerging = (inTree) => {
	try {
		inTree(["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
		return true;
	} catch (err) {
		if (caught(err).status === 1) return false;
		throw err;
	}
};

/**
 * @param {(args: string[]) => string} inTree
 * @param {string} file
 */
const changedOnBothSides = (inTree, file) => {
	const stages = new Set(
		inTree(["ls-files", "-u", "--", file])
			.split("\n")
			.filter(Boolean)
			.map((l) => l.split(/\s+/)[2]),
	);
	return stages.has("2") && stages.has("3");
};

/** @param {unknown} at */
const parseLedgerTime = (at) => Date.parse(String(at)) || 0;

/**
 * @param {string} file
 * @returns {VerdictLedger}
 */
function verdictLedger(file) {
	return {
		get(sha, files, pass = 1) {
			const key = fileSetKey(files);
			const rows = readJsonl(file)?.rows ?? [];
			for (const row of rows.toReversed()) {
				if (row.sha !== sha || !isStrings(row.files)) continue;
				if (fileSetKey(row.files) !== key || (row.pass ?? 1) !== pass) continue;
				const verdict = parseVerdict(row.verdict);
				if (verdict) return { verdict, at: parseLedgerTime(row.at) };
			}
			return null;
		},
		add(sha, files, v, pass = 1) {
			appendRetained(
				file,
				{
					at: new Date(now()).toISOString(),
					sha,
					files: [...files].sort(),
					...(pass === 1 ? {} : { pass }),
					verdict: v,
				},
				VERDICT_RETAIN_MS,
				{ now: () => now() },
			);
		},
	};
}

/**
 * @param {(api: string) => unknown} read
 * @param {string} root
 * @param {string} sha
 * @returns {RuleFailure[]|null}
 */
function readRuleFailures(read, root, sha) {
	const repo = resolveKey("codeRepo", { root }) || "{owner}/{repo}";
	const base = `repos/${repo}/rulesets/rule-suites`;
	const listed = read(
		`${base}?ref=refs/heads/${VERIFIED_BRANCH}&rule_suite_result=fail&time_period=${RULE_SUITE_PERIOD}&per_page=${RULE_SUITE_PAGE}`,
	);
	const ids = (Array.isArray(listed) ? listed : [])
		.map((r) => asObject(r))
		.filter((r) => r?.after_sha === sha && typeof r.id === "number")
		.map((r) => Number(r?.id));
	if (ids.length === 0) return null;
	const evaluations = asObject(
		read(`${base}/${Math.max(...ids)}`),
	)?.rule_evaluations;
	return (Array.isArray(evaluations) ? evaluations : [])
		.map((e) => asObject(e))
		.filter((e) => e?.result === "fail")
		.map((e) => ({
			rule: String(e?.rule_type ?? ""),
			details: String(e?.details ?? ""),
		}));
}

/**
 * @param {string} file
 * @returns {RefusedRecord}
 */
function refusedRecord(file) {
	return {
		refusalOf(sha) {
			const rows = readJsonl(file)?.rows ?? [];
			const row = rows.find(
				(r) => r.sha === sha && typeof r.reason === "string",
			);
			return row ? String(row.reason) : null;
		},
		add(sha, reason) {
			fs.appendFileSync(
				file,
				`${JSON.stringify({ at: new Date(now()).toISOString(), sha, reason })}\n`,
			);
		},
	};
}

/**
 * @param {string} root
 * @returns {QueueLanderDeps["logQueue"]}
 */
const queueLogger = (root) => (event, m) => {
	const file = queueLogFile(root);
	const ref = queueHead(m.name);
	if (event !== "take" && readNewestEvent(file, ref, m.sha) === event) return;
	logQueueEvent(file, event, { ref, sha: m.sha, at: now() });
};

module.exports = {
	queueGit,
	queueLogger,
	refusedRecord,
	verdictLedger,
};
