#!/usr/bin/env node
const { gitOutcome, SHORT_SHA } = require("./lib/git.js");
const { scriptPath } = require("./lib/script-path.js");
const { ignoreFailure } = require("./lib/caught.js");
const { asObject } = require("./lib/json-shape.mts");
const { readInProgress } = require("./lib/commit-in-progress.js");
const fs = require("node:fs");
const { dataOrNull, dataOrThrow, readText } = require("./lib/file-read.js");
const { writeFileAtomic } = require("./lib/atomic-write.js");
const path = require("node:path");
const { PROGRAM_EXT_SOURCE } = require("./lib/test-kind.mts");
const { SURFACE_ANCHORS } = require("./lib/surface-anchors-file.mts");
const { isUnder } = require("./lib/is-under.mts");
const { frontmatterValue } = require("./lib/frontmatter.mts");
const {
	DigestUnavailable,
	readAt,
	readSnapshot,
	prefetchAcross,
	prefetchReach,
	digestAt,
	ownDigestAt,
	entriesIn,
	guardsChangedBy,
	parseReachReads,
	REACH_READS,
	buildDriftList,
	buildReachReadsRemedy,
	reachReadsDrift,
	readReachReads,
} = require("./lib/census-digest");
const { brokenError, runCheck, errMessage } = require("./lib/check");
const { readCommitOrBroken } = require("./lib/commit-sha.js");
const { readObjectBatch, listTree } = require("./lib/git-objects");
const { GIT_MODE } = require("./lib/git-mode.js");
const { claimDataFile } = require("./lib/doc-map-generator");
const {
	readOwnHookSources,
	hooksOf,
	ownHooksFile,
} = require("./lib/core-hooks.js");
const { CeilingPassed, buildGitCeiling } = require("./lib/git-ceiling.js");
const { envNumber } = require("./lib/env-number.mts");
const {
	AFTER_COMMIT_CEILING_MS,
	CEILING_ENV,
	TOUCHED_BY_CEILING_MS,
	readTouchedBy,
	touchedByCeiling,
} = require("./lib/touched-by.js");
const { buildHookCommandLine } = require("./lib/rule-emission");
/** #6526 */
const replayLib = () => require("./lib/census-replay.mts");
const reanchorLib = () => require("./lib/census-reanchor.mts");
const rowLib = () => require("./lib/census-row.mts");

const CENSUS_FINGERPRINT = `${SURFACE_ANCHORS} check-instruction-surface bookkeeping`;

/** @typedef {{ digest: string, ownDigest?: string, anchoredAt?: string, verdict: string, selfSufficient?: string, source?: string, payloads?: unknown }} GuardAnchor */
/** @typedef {{ total: number, byEvent: Record<string, number> }} HookCounts */
/** @typedef {{ distinct: number, own: number, vendored: number, disabled: number }} SkillCounts */
/** @typedef {{ link: boolean, text: string | null }} SkillEntry */
/**
 * @typedef {{
 *   poolFiles: Record<string, number>,
 *   poolRules: { total: number },
 *   hooks: HookCounts,
 *   hookCommands: Record<string, string>,
 *   skills: SkillCounts,
 *   guards: Record<string, GuardAnchor>,
 *   reachReads: string[],
 *   measuredAt?: { date?: string, census?: string, document?: string },
 *   [section: string]: unknown,
 * }} Baseline
 */
/** @typedef {import("./lib/check").Ctx} Ctx */
/** @typedef {import("./lib/census-digest").Snapshot} Snapshot */
/**
 * @typedef {{
 *   root: string,
 *   isRepo: () => boolean,
 *   readSnapAt: (rev?: string) => Snapshot,
 *   readHookSourcesAt: (rev?: string) => ReturnType<typeof readOwnHookSources>,
 * }} Tree
 */
/** @typedef {Pick<Ctx, "broken">} BrokenCtx */
/**
 * @typedef {ReturnType<typeof rowsTouched> & ReturnType<typeof settleTouched>} Touched
 */

const REACH_READS_TAG = "REACH-READS-MOVED";

// guess, lucmoseley/mantahostels#1771
const DEFAULT_THRESHOLD_PCT = 10;

/** @type {Record<string, (tree: Tree, rev: string | undefined) => object>} */
const COUNTERS = {
	hooks: (tree, rev) => hookCountsPlain(tree, rev),
	skills: (tree, rev) => skillCounts(tree, rev),
};

const REQUIRED_SECTIONS = [
	"poolFiles",
	"poolRules",
	"hooks",
	"hookCommands",
	"skills",
	"guards",
];

// measured, #6878: verdicts' median 4,855 characters, re-feed passages' p90 1,578
const VERDICT_CAP = 8000;
// guess, #6878
const EXCERPT_CHARS = 160;
// guess, #7775
const REANCHOR_REPLAY_CEILING_MS = 180_000;

/**
 * @param {string} text
 * @returns {string}
 */
function excerptOf(text) {
	if (text.length <= EXCERPT_CHARS) return text;
	const cut = text.slice(0, EXCERPT_CHARS);
	const head = cut.slice(
		0,
		cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : cut.length,
	);
	return `${head} … (${text.length - head.length} more characters in the anchors file)`;
}

/**
 * @param {GuardAnchor} anchor
 * @returns {string}
 */
const verdictOf = (anchor) =>
	`timing "${excerptOf(anchor.verdict)}", self-sufficient "${excerptOf(anchor.selfSufficient ?? "unrecorded")}"`;

/**
 * #6512
 * @param {string} root
 * @returns {Tree}
 */
function openTree(root) {
	/** @type {boolean | undefined} */
	let repo;
	const isRepo = () => {
		repo ??= isGitRepo(root);
		return repo;
	};
	/** @type {Map<string, Snapshot>} */
	const snaps = new Map();
	/** @type {Map<string, ReturnType<typeof readOwnHookSources>>} */
	const hookSources = new Map();
	return {
		root,
		isRepo,
		readSnapAt(rev = "HEAD") {
			let snap = snaps.get(rev);
			if (snap === undefined) {
				snap = readSnapshot(root, rev);
				snaps.set(rev, snap);
			}
			return snap;
		},
		readHookSourcesAt(rev = "HEAD") {
			let sources = hookSources.get(rev);
			if (sources === undefined) {
				sources = readOwnHookSources(root, {
					rev: isRepo() ? rev : undefined,
				});
				hookSources.set(rev, sources);
			}
			return sources;
		},
	};
}

/**
 * @param {Tree} tree
 * @param {string} rev
 * @returns {{rev: string | undefined}}
 */
function revAt(tree, rev) {
	return { rev: tree.isRepo() ? rev : undefined };
}

/**
 * @param {BrokenCtx} ctx
 * @param {Tree} tree
 * @param {string} [rev]
 * @returns {Record<string, unknown>}
 */
function readHooks(ctx, tree, rev = "HEAD") {
	let sources;
	try {
		sources = tree.readHookSourcesAt(rev);
	} catch (e) {
		return ctx.broken(`${errMessage(e)}. Nothing counted.`);
	}
	const hooks = hooksOf(sources);
	if (hooks === null) {
		const at = revAt(tree, rev);
		return ctx.broken(
			`no ${ownHooksFile(tree.root, at)} ${at.rev ? `at ${rev} ` : ""}under ${tree.root}. Nothing counted.`,
		);
	}
	return hooks;
}

/**
 * @param {BrokenCtx} ctx
 * @param {Tree} tree
 * @param {string} [rev]
 * @returns {HookCounts}
 */
function hookCounts(ctx, tree, rev) {
	/** @type {Record<string, number>} */
	const byEvent = {};
	let total = 0;
	for (const [event, groups] of Object.entries(readHooks(ctx, tree, rev))) {
		const n = (Array.isArray(groups) ? groups : []).reduce(
			(sum, g) => sum + (Array.isArray(g?.hooks) ? g.hooks.length : 0),
			0,
		);
		byEvent[event] = n;
		total += n;
	}
	return { total, byEvent };
}

/**
 * @param {BrokenCtx} ctx
 * @param {Tree} tree
 * @param {string} [rev]
 * @returns {Record<string, string>}
 */
function readHookCommands(ctx, tree, rev) {
	/** @type {Record<string, string>} */
	const out = {};
	for (const [event, groups] of Object.entries(readHooks(ctx, tree, rev))) {
		for (const [key, line] of eventHookCommands(event, groups)) out[key] = line;
	}
	return out;
}

/**
 * @param {string} event
 * @param {unknown} groups
 * @returns {[string, string][]}
 */
function eventHookCommands(event, groups) {
	/** @type {[string, string][]} */
	const pairs = [];
	for (const g of Array.isArray(groups) ? groups : []) {
		for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
			const line = buildHookCommandLine(h);
			if (!line) continue;
			const key = buildHookKey(event, h, line);
			if (key) pairs.push([key, line]);
		}
	}
	return pairs;
}

const HOOK_SCRIPT = new RegExp(
	String.raw`scripts\/[\w./-]+${PROGRAM_EXT_SOURCE}`,
);

/**
 * @param {string} event
 * @param {{ if?: unknown }} hook
 * @param {string} line
 * @returns {string | null}
 */
function buildHookKey(event, hook, line) {
	const m = line.match(HOOK_SCRIPT);
	if (!m) return null;
	const cond = typeof hook.if === "string" && hook.if ? ` if ${hook.if}` : "";
	return `${event} ${m[0]}${cond}`;
}

/**
 * @param {Tree} tree
 * @param {string} [rev]
 * @returns {SkillCounts}
 */
function skillCounts({ root, isRepo }, rev = "HEAD") {
	if (!isRepo()) return diskSkillCounts(root);
	const listing = listTree(rev, [".claude/skills/"], {
		cwd: root,
		recursive: false,
	});
	const listed = listing
		.filter((e) => e.mode === GIT_MODE.tree || e.mode === GIT_MODE.symlink)
		.map((e) => ({ link: e.mode === GIT_MODE.symlink, rel: e.path }));
	const texts = followedTexts(
		root,
		rev,
		listed.map(({ rel }) => `${rel}/SKILL.md`),
	);
	return tallySkills(
		listed.map(({ link }, i) => ({ link, text: texts[i] ?? null })),
	);
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {string[]} rels
 * @returns {(string | null)[]}
 */
function followedTexts(root, rev, rels) {
	const objects = readObjectBatch(
		rels.map((rel) => `${rev}:./${rel}`),
		`${rev}'s SKILL.md files`,
		{ cwd: root, followSymlinks: true },
	);
	return rels.map((rel, i) => {
		const object = objects[i];
		if (object?.type === "blob") return object.body.toString("utf8");
		if (object?.type === "symlink")
			return dataOrNull(readText(path.join(root, rel)));
		return null;
	});
}

/** @param {string} root */
function isGitRepo(root) {
	const r = gitOutcome(["-C", root, "rev-parse", "--git-dir"], [128]);
	if (!r.ok) throw brokenError(`git rev-parse --git-dir failed: ${r.why}`);
	return r.out !== "";
}

/**
 * @param {string} root
 * @returns {SkillCounts}
 */
function diskSkillCounts(root) {
	const dir = path.join(root, ".claude", "skills");
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch {
		return tallySkills([]);
	}
	/** @type {SkillEntry[]} */
	const entries = [];
	for (const name of names.sort()) {
		const at = path.join(dir, name);
		ignoreFailure(() =>
			entries.push({
				link: fs.lstatSync(at).isSymbolicLink(),
				text: dataOrNull(readText(path.join(at, "SKILL.md"))),
			}),
		);
	}
	return tallySkills(entries);
}

/**
 * @param {SkillEntry[]} entries
 * @returns {SkillCounts}
 */
function tallySkills(entries) {
	let own = 0;
	let vendored = 0;
	let disabled = 0;
	for (const { link, text } of entries) {
		if (text === null) continue;
		if (link) vendored++;
		else own++;
		if (frontmatterValue(text, "disable-model-invocation") === "true")
			disabled++;
	}
	return { distinct: own + vendored, own, vendored, disabled };
}

/**
 * @param {Tree} tree
 * @param {Record<string, number>} baselined
 * @param {string} [rev]
 * @returns {Record<string, number | null>}
 */
function readPoolSizes(tree, baselined, rev) {
	const snap = tree.readSnapAt(rev);
	const rels = Object.keys(baselined);
	prefetchAcross([[snap, rels]]);
	/** @type {Record<string, number | null>} */
	const out = {};
	for (const rel of rels) {
		const bytes = readAt(snap, rel);
		out[rel] = bytes === null ? null : bytes.length;
	}
	return out;
}

/**
 * @param {Tree} tree
 * @param {Record<string, GuardAnchor>} guards
 * @returns {Record<string, string | null>}
 */
function guardDigests(tree, guards) {
	const snap = tree.readSnapAt();
	const rels = Object.keys(guards);
	prefetchReach([[snap, rels]]);
	/** @type {Record<string, string | null>} */
	const out = {};
	for (const rel of rels) out[rel] = digestAt(snap, rel);
	return out;
}

/**
 * @param {Record<string, number>} live
 * @param {Record<string, number>} was
 * @returns {string}
 */
function perEvent(live, was = {}) {
	const events = [
		...new Set([...Object.keys(live), ...Object.keys(was)]),
	].sort();
	const moved = events
		.filter((e) => (live[e] ?? 0) !== (was[e] ?? 0))
		.map((e) => `${e} ${was[e] ?? 0} -> ${live[e] ?? 0}`);
	return moved.length > 0 ? moved.join("; ") : "no single event moved";
}

/**
 * @param {Ctx} ctx
 * @param {string} file
 * @returns {Baseline}
 */
function readBaseline(ctx, file) {
	const read = readText(file);
	if (read.state === "unreadable")
		return ctx.broken(`cannot read the baseline ${file}: ${read.message}`);
	if (read.state === "absent")
		return ctx.broken(
			`no baseline at ${file}. Write one with --rebaseline, or point --baseline at it.`,
		);
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(read.data);
	} catch (e) {
		return ctx.broken(`${file} will not parse: ${errMessage(e)}`);
	}
	const baseline = asObject(parsed) ?? {};
	const missing = REQUIRED_SECTIONS.filter((k) => !asObject(baseline[k]));
	if (missing.length > 0)
		return ctx.broken(
			`${file} is missing ${missing.join(", ")}, or holds one that is not an object — nothing to compare against.`,
		);
	try {
		baseline.reachReads = parseReachReads(baseline);
	} catch (e) {
		return ctx.broken(errMessage(e));
	}
	return /** @type {Baseline} */ (baseline);
}

/** @typedef {{ rev?: string, only?: Set<string> | null }} RebaselineScope */

/**
 * @param {Tree} tree
 * @param {Baseline} baseline
 * @param {RebaselineScope} scope
 * @returns {{ rows: Record<string, GuardAnchor>, anchored: string[], goneNamed: string[] }}
 */
function rebaselineGuards(tree, baseline, { rev, only }) {
	/** @type {Record<string, GuardAnchor>} */
	const guards = {};
	/** @type {string[]} */
	const anchored = [];
	/** @type {string[]} */
	const goneNamed = [];
	const snap = tree.readSnapAt(rev);
	const scoped = Object.keys(baseline.guards).filter(
		(rel) => !only || only.has(rel),
	);
	prefetchReach([[snap, scoped]]);
	for (const [rel, anchor] of Object.entries(baseline.guards)) {
		if (!scoped.includes(rel)) {
			guards[rel] = anchor;
			continue;
		}
		const digest = digestAt(snap, rel);
		if (digest === null) {
			if (only) goneNamed.push(rel);
			continue;
		}
		const { digest: _d, ownDigest: _o, anchoredAt: _a, ...rest } = anchor;
		const own = ownDigestAt(snap, rel);
		guards[rel] = {
			digest,
			...(own !== null && { ownDigest: own }),
			...(snap.commit !== null && { anchoredAt: snap.commit }),
			...rest,
		};
		if (rest.source !== undefined)
			guards[rel].source = reanchorLib().unmarkSource(rest.source);
		if (only) anchored.push(rel);
	}
	return { rows: guards, anchored, goneNamed };
}

/**
 * @param {Tree} tree
 * @param {Baseline} baseline
 * @param {RebaselineScope} scope
 * @returns {{ rows: Record<string, number>, anchored: string[], goneNamed: string[] }}
 */
function rebaselinePoolFiles(tree, baseline, { rev, only }) {
	if (!only)
		return {
			rows: /** @type {Record<string, number>} */ (
				Object.fromEntries(
					Object.entries(readPoolSizes(tree, baseline.poolFiles, rev)).filter(
						([, bytes]) => bytes !== null,
					),
				)
			),
			anchored: [],
			goneNamed: [],
		};
	/** @type {string[]} */
	const anchored = [];
	/** @type {string[]} */
	const goneNamed = [];
	const rows = {
		...baseline.poolFiles,
		...Object.fromEntries(
			[...only]
				.filter((k) => k in baseline.poolFiles)
				.map((k) => {
					const bytes = readAt(tree.readSnapAt(rev), k);
					if (bytes === null) {
						goneNamed.push(k);
						return [k, undefined];
					}
					anchored.push(k);
					return [k, bytes.length];
				})
				.filter(([, bytes]) => bytes !== undefined),
		),
	};
	return { rows, anchored, goneNamed };
}

/**
 * @param {Baseline} baseline
 * @param {Record<string, string>} liveHookCommands
 * @param {RebaselineScope} scope
 * @returns {{ rows: Record<string, string>, anchored: string[] }}
 */
function rebaselineHookCommands(baseline, liveHookCommands, { only }) {
	if (!only) return { rows: liveHookCommands, anchored: [] };
	const anchored = [...only].filter((k) => k in liveHookCommands);
	const rows = Object.fromEntries(
		Object.entries(baseline.hookCommands).filter(
			([k]) => !only.has(k) || k in liveHookCommands,
		),
	);
	for (const k of anchored)
		rows[k] = /** @type {string} */ (liveHookCommands[k]);
	return { rows, anchored };
}

/**
 * @param {Baseline} baseline
 * @param {Set<string>} only
 * @param {Set<string>} settled
 * @returns {string[]}
 */
function knownButGone(baseline, only, settled) {
	return [...only].filter(
		(k) =>
			!settled.has(k) &&
			(k in baseline.hookCommands || k in baseline.poolFiles),
	);
}

/**
 * @param {Tree} tree
 * @param {string} file
 * @param {Baseline} baseline
 * @param {{ claim: boolean, rev?: string, only?: Set<string> | null }} opts
 * @returns {{ next: Baseline, anchored: Set<string>, goneNamed: Set<string> }}
 */
function rebaseline(tree, file, baseline, { claim, rev, only }) {
	const scope = { rev, only };

	const guards = rebaselineGuards(tree, baseline, scope);
	const poolFiles = rebaselinePoolFiles(tree, baseline, scope);
	const liveHookCommands = readHookCommandsPlain(tree, rev);
	const hookCommands = rebaselineHookCommands(
		baseline,
		liveHookCommands,
		scope,
	);
	const anchored = new Set([
		...guards.anchored,
		...poolFiles.anchored,
		...hookCommands.anchored,
		...[...Object.keys(COUNTERS), REACH_READS].filter((k) => only?.has(k)),
	]);
	const goneNamed = new Set([...guards.goneNamed, ...poolFiles.goneNamed]);
	if (only)
		for (const k of knownButGone(
			baseline,
			only,
			new Set([...anchored, ...goneNamed]),
		))
			goneNamed.add(k);
	const next = {
		...baseline,
		poolFiles: poolFiles.rows,
		hookCommands: hookCommands.rows,
		guards: guards.rows,
		[REACH_READS]: liveReachReads(tree, guards.rows, rev),
		...Object.fromEntries(
			Object.entries(COUNTERS).map(([k, count]) => [
				k,
				only && !only.has(k) ? baseline[k] : count(tree, rev),
			]),
		),
	};
	if (claim) claimDataFile(file);
	writeFileAtomic(file, `${JSON.stringify(next, null, "\t")}\n`);
	return { next, anchored, goneNamed };
}

const plainCtx = {
	broken: (/** @type {string} */ m) => {
		throw brokenError(m);
	},
};

function hookCountsPlain(
	/** @type {Tree} */ tree,
	/** @type {string | undefined} */ rev,
) {
	return hookCounts(plainCtx, tree, rev);
}

function readHookCommandsPlain(
	/** @type {Tree} */ tree,
	/** @type {string | undefined} */ rev,
) {
	return readHookCommands(plainCtx, tree, rev);
}

// #6079, #6099
const UNMADE_COMMIT_FINISH = new Map([
	["merge", "git commit"],
	["cherry-pick", "git cherry-pick --continue"],
	["revert", "git revert --continue"],
	["am", "git am --continue"],
]);

/**
 * @param {string} root
 * @param {string[]} args
 */
function readGitOrBroken(root, args) {
	const r = gitOutcome(["-C", root, ...args], []);
	if (!r.ok) throw brokenError(`git ${args.join(" ")} failed: ${r.why}`);
	return r.out.trim();
}

/**
 * @param {string} root
 */
function isEditStop(root) {
	const done = readGitOrBroken(root, [
		"rev-parse",
		"--path-format=absolute",
		"--git-path",
		"rebase-merge/done",
	]);
	const text = dataOrThrow(readText(done));
	if (text === null) return false;
	const last = text.trim().split("\n").pop() || "";
	return /^(edit|e)\s/.test(last);
}

/**
 * @param {string} root
 * @param {import("./lib/commit-in-progress.js").InProgress[]} operations
 * @returns {{ marker: string, what: string, finish: string } | null}
 */
function readStoppedRebasePick(root, operations) {
	const rebase = operations.find(
		(e) => e.operation === "rebase" || e.operation === "rebase-apply",
	);
	if (!rebase || readCommitOrBroken("REBASE_HEAD", root) === null) return null;
	if (readGitOrBroken(root, ["diff", "--cached", "--name-only", "HEAD"]) === "")
		return null;
	return {
		marker: "REBASE_HEAD, with the index differing from HEAD",
		what: "rebase",
		finish:
			rebase.operation === "rebase" && isEditStop(root)
				? "git commit --amend"
				: "git rebase --continue",
	};
}

/**
 * @param {string} root
 * @returns {{ marker: string, what: string, finish: string } | null}
 */
function readCommitInProgress(root) {
	const r = readInProgress(root);
	if (!r.ok) throw brokenError(r.why);
	for (const [what, finish] of UNMADE_COMMIT_FINISH) {
		const standing = r.operations.find((e) => e.operation === what);
		if (standing) return { marker: standing.marker, what, finish };
	}
	return readStoppedRebasePick(root, r.operations);
}

/**
 * @param {Tree} tree
 * @param {string} anchors
 * @param {Baseline} baseline
 * @param {Set<string> | null} only
 * @returns {string[]}
 */
function readUncommittedInputs(tree, anchors, baseline, only) {
	const { root } = tree;
	const listed = (/** @type {string[]} */ args) =>
		readGitOrBroken(root, args)
			.split("\0")
			.filter((rel) => rel && rel !== anchors);
	const worked = listed(["diff", "--name-only", "--no-renames", "-z", "HEAD"]);
	// #7985
	const staged = listed([
		"diff",
		"--cached",
		"--name-only",
		"--no-renames",
		"-z",
		"HEAD",
	]);
	const changed = [...new Set([...worked, ...staged])];
	const untracked = listed([
		"ls-files",
		"--others",
		"--exclude-standard",
		"-z",
	]);
	if (changed.length === 0 && untracked.length === 0) return [];
	const isNamed = (/** @type {string} */ k) => !only || only.has(k);
	const readersFrom = (
		/** @type {import("./lib/census-digest.js").PriorSource} */ prior,
	) =>
		guardsChangedBy(
			root,
			Object.keys(baseline.guards).filter(
				(rel) => isNamed(rel) || isNamed(REACH_READS),
			),
			"HEAD",
			{
				entriesOf: entriesIn(baseline.guards),
				reads: baseline.reachReads,
				prior,
			},
		).readersOf;
	const onDisk = readersFrom("working-tree");
	const inIndex = readersFrom("index");
	const readersOf = (/** @type {string} */ rel) =>
		onDisk(rel).length > 0 || (staged.includes(rel) && inIndex(rel).length > 0)
			? [rel]
			: [];
	const pool = new Set(Object.keys(baseline.poolFiles).filter(isNamed));
	const liveHookCommands = readHookCommandsPlain(tree, "HEAD");
	const hookNamed =
		!only ||
		[...only].some(
			(k) =>
				k === "hooks" || k in baseline.hookCommands || k in liveHookCommands,
		);
	const hookFiles = new Set(
		hookNamed
			? tree.readHookSourcesAt("HEAD").map((s) => path.relative(root, s.file))
			: [],
	);
	const skillsNamed = isNamed("skills");
	// #7348
	const isListedAtHead = (/** @type {string} */ rel) =>
		hookFiles.has(rel) || (skillsNamed && isUnder(rel, [".claude/skills"]));
	return [...changed, ...untracked].filter(
		(rel) => pool.has(rel) || isListedAtHead(rel) || readersOf(rel).length > 0,
	);
}

/**
 * @param {Ctx} ctx
 * @param {Tree} tree
 * @param {Baseline} baseline
 * @param {{ file: string, only: Set<string> | null }} scope
 */
function refuseUncommittedInputs(ctx, tree, baseline, { file, only }) {
	if (!tree.isRepo() || ctx.has("--at")) return;
	const anchors = path.relative(tree.root, file);
	const uncommitted = readUncommittedInputs(tree, anchors, baseline, only);
	if (uncommitted.length > 0)
		ctx.usageError(
			`${uncommitted.length} file(s) feeding the rows you are re-anchoring differ from HEAD, uncommitted, staged or untracked: ${uncommitted.join(", ")}. A re-anchor records HEAD's tree, so those rows would read stale once that change commits. Commit it first, leaving ${anchors} out, then re-anchor and commit ${anchors} (#7348). To anchor HEAD as it stands on purpose, pass --at HEAD.`,
		);
}

/**
 * @param {Ctx} ctx
 * @param {Tree} tree
 * @param {Baseline} baseline
 * @param {{ only: Set<string> | null, rev: string, file: string }} scope
 */
function refuseVaryingPayloads(ctx, tree, baseline, { only, rev, file }) {
	if (!tree.isRepo()) return;
	const sha = readCommitOrBroken(rev, tree.root);
	if (sha === null) return;
	const anchors = path.relative(tree.root, file);
	const snap = tree.readSnapAt(rev);
	/** @type {Record<string, import("./lib/census-replay.mts").Payload[]>} */
	const rows = {};
	let varying;
	try {
		for (const [rel, row] of Object.entries(baseline.guards)) {
			if ((only && !only.has(rel)) || readAt(snap, rel) === null) continue;
			const payloads = replayLib().payloadsOf(rel, row.payloads);
			if (payloads.length > 0) rows[rel] = payloads;
		}
		varying = replayLib().replayTwice(tree.root, { sha, rev }, rows, {
			ceiling: buildGitCeiling({
				label: "--rebaseline",
				ms: envNumber(
					"WFC_REANCHOR_REPLAY_CEILING_MS",
					REANCHOR_REPLAY_CEILING_MS,
				),
			}),
		});
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault || e instanceof CeilingPassed))
			throw e;
		return ctx.usageError(
			`the re-anchor could not run each payload twice at ${rev}: ${errMessage(e)}. Fix the payload in ${anchors}, or re-run with more time (WFC_REANCHOR_REPLAY_CEILING_MS).`,
		);
	}
	const found = Object.entries(varying);
	if (found.length === 0) return;
	ctx.usageError(
		`${found.length} row(s) print differently on two runs of one payload at ${rev}: ${found
			.map(
				([rel, v]) =>
					`${rel}'s payload ${v.payload} at ${v.where}, ${JSON.stringify(v.first)} then ${JSON.stringify(v.second)}`,
			)
			.join(
				"; ",
			)}. Add a mask for the varying part to that payload in ${anchors}, or make its input deterministic, then re-anchor.`,
	);
}

/**
 * @param {Ctx} ctx
 * @param {Tree} tree
 * @param {string} file
 * @param {Baseline} baseline
 */
function runRebaseline(ctx, tree, file, baseline) {
	const { root } = tree;
	const only = ctx.has("--only")
		? new Set(
				ctx
					.value("--only", "")
					.split(",")
					.map((/** @type {string} */ s) => s.trim())
					.filter(Boolean),
			)
		: null;
	if (only && only.size === 0) ctx.usageError("--only named no key.");
	const pending = tree.isRepo() ? readCommitInProgress(root) : null;
	if (pending)
		ctx.usageError(
			`${/^[aeiou]/.test(pending.what) ? "an" : "a"} ${pending.what} is in progress (${pending.marker}), and the commit it makes does not exist yet: a re-anchor now would record an older tree, and that commit would carry expired rows. Make that commit first (${pending.finish}), then re-anchor and commit ${path.relative(root, file)} (#6079).`,
		);
	const rev = ctx.value("--at", "HEAD");
	if (tree.isRepo() && readCommitOrBroken(rev, root) === null)
		ctx.usageError(`--at ${rev} names no commit git can resolve.`);
	if (only) {
		refuseUnknownOnlyKeys(ctx, tree, baseline, { only, rev });
		refuseLongVerdicts(ctx, tree, baseline, { only, rev });
	}
	refuseUncommittedInputs(ctx, tree, baseline, { file, only });
	refuseVaryingPayloads(ctx, tree, baseline, { only, rev, file });
	const { next, anchored, goneNamed } = rebaseline(tree, file, baseline, {
		claim: !ctx.has("--no-claim"),
		rev,
		only,
	});
	return {
		okLine: only
			? `re-anchored ${path.relative(root, file)}: ${anchored.size} of ${only.size} named row(s) (${[...anchored].join(", ") || "none"})${goneNamed.size > 0 ? `; ${goneNamed.size} named row(s) dropped, gone from the live tree (${[...goneNamed].join(", ")})` : ""}. Every unnamed row and count is untouched.`
			: `re-anchored ${path.relative(root, file)}: ${Object.keys(next.guards).length} guards, ${next.hooks.total} hook entries (${Object.keys(next.hookCommands).length} command texts), ${next.skills.distinct} skills. The verdicts are unchanged — re-anchoring asserts you re-measured them.`,
		data: { rebaselined: true },
	};
}

/**
 * @param {Ctx} ctx
 * @param {Tree} tree
 * @param {Baseline} baseline
 * @param {{ only: Set<string>, rev: string }} scope
 */
function refuseUnknownOnlyKeys(ctx, tree, baseline, { only, rev }) {
	const known = new Set([
		...Object.keys(COUNTERS),
		REACH_READS,
		...Object.keys(baseline.guards),
		...Object.keys(baseline.hookCommands),
		...Object.keys(baseline.poolFiles),
		...Object.keys(readHookCommandsPlain(tree, rev)),
	]);
	const unknown = [...only].filter((k) => !known.has(k));
	if (unknown.length > 0)
		ctx.usageError(
			`--only names ${unknown.length} key(s) with no row in the baseline: ${unknown.join(", ")}. A guard or pool-file key is its rel path (e.g. scripts/guard-foo.sh or CLAUDE.md); the hook-entry and skill counts are \`hooks\` and \`skills\`; a hook-command key is "<event> <path>", plus " if <cond>" where the entry has an \`if\` condition; --only splits on commas, so a condition holding one cannot be named.`,
		);
}

/** @typedef {(tag: string, message: string, data: object, key: string) => void} Raise */

/**
 * @param {Raise} raise
 * @param {HookCounts} hooks
 * @param {Baseline} baseline
 * @param {string} file
 */
function checkHookCounts(raise, hooks, baseline, file) {
	if (hooks.total !== baseline.hooks.total) {
		raise(
			"HOOK-COUNT",
			`${hooks.total} hook entries in ${file} against the census's ${baseline.hooks.total} (${perEvent(hooks.byEvent, baseline.hooks.byEvent)}). Table A is out of date; its count alone re-anchors with --only hooks.`,
			{ live: hooks.byEvent, baseline: baseline.hooks.byEvent },
			"HOOK-COUNT",
		);
		return;
	}
	for (const [event, n] of Object.entries(hooks.byEvent))
		if (n !== baseline.hooks.byEvent?.[event])
			raise(
				"HOOK-COUNT",
				`${event} carries ${n} hook entries against the census's ${baseline.hooks.byEvent?.[event] ?? 0}, at an unchanged total. Table A's rows moved between events; the count alone re-anchors with --only hooks.`,
				{},
				`HOOK-COUNT\t${event}`,
			);
}

/**
 * @param {string} key
 * @returns {{ event: string, subject: string, path: string }}
 */
function parseHookKey(key) {
	const sep = key.indexOf(" ");
	if (sep === -1) return { event: "", subject: key, path: key };
	const subject = key.slice(sep + 1);
	const end = subject.indexOf(" ");
	return {
		event: key.slice(0, sep),
		subject,
		path: end === -1 ? subject : subject.slice(0, end),
	};
}

/**
 * @param {{ event: string, subject: string, path: string }} was
 * @param {string[]} liveKeys
 * @returns {{ key: string, kind: "event" | "condition" } | null}
 */
function successorOf(was, liveKeys) {
	const moved = liveKeys.find((k) => parseHookKey(k).subject === was.subject);
	if (moved) return { key: moved, kind: "event" };
	const recond = liveKeys.find((k) => {
		const live = parseHookKey(k);
		return live.event === was.event && live.path === was.path;
	});
	return recond ? { key: recond, kind: "condition" } : null;
}

/**
 * @param {string} key
 * @param {{ event: string, subject: string }} parsed
 * @param {{ key: string, kind: "event" | "condition" } | null} successor
 * @returns {string}
 */
function buildGoneMessage(key, parsed, successor) {
	if (!successor)
		return `${key} no longer runs as a hook command; the census's citation of it has no live subject.`;
	if (successor.kind === "condition")
		return `${key} now runs under another condition, as \`${successor.key}\`; the census's citation of it under the old condition has no live subject.`;
	return `${parsed.subject} moved from ${parsed.event} to ${parseHookKey(successor.key).event}; the census's citation of it under the old event has no live subject there.`;
}

/**
 * @param {Raise} raise
 * @param {Record<string, string>} hookCommands
 * @param {Baseline} baseline
 * @returns {Set<string>}
 */
function checkHookCommandsGone(raise, hookCommands, baseline) {
	/** @type {Set<string>} */
	const reportedMoves = new Set();

	for (const [key, was] of Object.entries(baseline.hookCommands)) {
		const parsed = parseHookKey(key);
		const { event, path: hookPath } = parsed;
		const now = hookCommands[key];
		if (now === undefined) {
			const successor = successorOf(parsed, Object.keys(hookCommands));
			const movedTo = successor?.key;
			if (movedTo) reportedMoves.add(movedTo);
			raise(
				"HOOK-COMMAND-GONE",
				buildGoneMessage(key, parsed, successor),
				{
					event,
					path: hookPath,
					baseline: was,
					movedTo: movedTo ?? null,
				},
				`HOOK-COMMAND-GONE\t${key}`,
			);
			continue;
		}
		if (now === was) continue;
		raise(
			"HOOK-COMMAND",
			`${key}'s live hook command has changed since the census recorded it (was \`${was}\`, now \`${now}\`). Table A's row for it is unverified.`,
			{
				event,
				path: hookPath,
				live: now,
				baseline: was,
			},
			`HOOK-COMMAND\t${key}`,
		);
	}
	return reportedMoves;
}

/**
 * @param {Raise} raise
 * @param {Record<string, string>} hookCommands
 * @param {Baseline} baseline
 * @param {Set<string>} reportedMoves
 */
function checkHookCommandsNew(raise, hookCommands, baseline, reportedMoves) {
	for (const [key, now] of Object.entries(hookCommands)) {
		if (key in baseline.hookCommands) continue;
		if (reportedMoves.has(key)) continue;
		const { event, path: hookPath } = parseHookKey(key);
		raise(
			"HOOK-COMMAND-NEW",
			`${key} runs as a hook command with no row in the census's hookCommands (\`${now}\`). Table A has never covered it.`,
			{ event, path: hookPath, live: now },
			`HOOK-COMMAND-NEW\t${key}`,
		);
	}
}

/**
 * @param {Raise} raise
 * @param {SkillCounts} skills
 * @param {Baseline} baseline
 */
function checkSkillCounts(raise, skills, baseline) {
	for (const key of /** @type {(keyof SkillCounts)[]} */ ([
		"distinct",
		"own",
		"vendored",
		"disabled",
	]))
		if (skills[key] !== baseline.skills?.[key])
			raise(
				"SKILL-COUNT",
				`${skills[key]} ${key} skill directories against the census's ${baseline.skills?.[key] ?? 0}. Part 3's table is out of date; its counts alone re-anchor with --only skills.`,
				{ key, live: skills[key], baseline: baseline.skills?.[key] },
				`SKILL-COUNT\t${key}`,
			);
}

/**
 * @param {Raise} raise
 * @param {Record<string, number | null>} pool
 * @param {Baseline} baseline
 * @param {number} threshold
 */
function checkPoolFiles(raise, pool, baseline, threshold) {
	for (const [rel, was] of Object.entries(baseline.poolFiles)) {
		const now = pool[rel];
		if (now === undefined)
			throw new Error(`readPoolSizes returned no entry for ${rel}`);
		if (now === null) {
			raise(
				"POOL-GONE",
				`${rel} is no longer in the tree. Every census row citing it is dead.`,
				{},
				`POOL-GONE\t${rel}`,
			);
			continue;
		}
		const drift = ((now - was) / was) * 100;
		if (Math.abs(drift) < threshold) continue;
		const signed = `${drift >= 0 ? "+" : ""}${Math.round(drift)}%`;
		raise(
			"POOL-DRIFT",
			`${rel} is ${now} B against the ${was} B the census inventoried, ${signed}. Its share of the ${baseline.poolRules.total}-rule inventory, and every line citation into it, is unverified.`,
			{ path: rel, live: now, baseline: was, driftPct: Math.round(drift) },
			`POOL-DRIFT\t${rel}`,
		);
	}
}

/**
 * @param {Raise} raise
 * @param {Record<string, string | null>} digests
 * @param {Pick<Baseline, "guards">} baseline
 * @param {Record<string, string>} [labels]
 */
function checkGuards(raise, digests, baseline, labels = {}) {
	for (const [rel, anchor] of Object.entries(baseline.guards)) {
		const now = digests[rel];
		if (now === null) {
			raise(
				"GUARD-GONE",
				`${rel} is gone; the census's verdict — ${verdictOf(anchor)} — has no subject left.`,
				{
					path: rel,
					verdict: anchor.verdict,
					selfSufficient: anchor.selfSufficient,
				},
				`GUARD-GONE\t${rel}`,
			);
			continue;
		}
		if (now === anchor.digest) continue;
		const label = labels[rel];
		raise(
			"GUARD-CHANGED",
			`${rel} has changed since it was measured (anchored ${anchor.digest}, now ${now})${label ? ` — ${label}` : ""}. Its verdict — ${verdictOf(anchor)} — is unverified until the guard is fed a triggering payload again.`,
			{
				path: rel,
				verdict: anchor.verdict,
				selfSufficient: anchor.selfSufficient,
				...(label && { label }),
			},
			`GUARD-CHANGED\t${rel}`,
		);
	}
}

/**
 * @param {Tree} tree
 * @param {Baseline} baseline
 * @param {Record<string, string | null>} digests
 * @returns {Record<string, string>}
 */
function labelStale(tree, baseline, digests) {
	if (!tree.isRepo()) return {};
	const head = readSnapshot(tree.root, "HEAD", { disk: false });
	if (head.commit === null) return {};
	/** @type {Record<string, GuardAnchor>} */
	const stale = {};
	for (const [rel, row] of Object.entries(baseline.guards)) {
		const now = digests[rel];
		if (now !== null && now !== undefined && now !== row.digest)
			stale[rel] = row;
	}
	if (Object.keys(stale).length === 0) return {};
	/** @param {string} rel */
	const owedLabel = (rel) =>
		`owed: the ticket whose commits moved it re-measures it, then runs  ${rowLib().rebaselineCommand([rel])}; on main, no later session owes it, and it is a findings-log sighting under ${CENSUS_FINGERPRINT}`;
	let settled;
	try {
		settled = rowLib().replayVerdicts(
			tree.root,
			{ sha: head.commit, rev: "HEAD" },
			stale,
			{
				ceiling: buildGitCeiling({
					label: "the census status run",
					ms: envNumber(
						"WFC_REANCHOR_REPLAY_CEILING_MS",
						REANCHOR_REPLAY_CEILING_MS,
					),
				}),
				ownMoved: (rel) => rowLib().ownMovedAt(head, rel, stale[rel] ?? {}),
			},
		);
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault)) throw e;
		return Object.fromEntries(
			Object.keys(stale).map((rel) => [
				rel,
				`${owedLabel(rel)}; ${errMessage(e)}`,
			]),
		);
	}
	/** @type {Record<string, string>} */
	const labels = {};
	for (const rel of Object.keys(stale)) {
		const label = labelOf(settled.verdicts[rel], owedLabel(rel));
		if (label) labels[rel] = label;
	}
	return labels;
}

/**
 * @param {import("./lib/census-row.mts").Verdict | undefined} verdict
 * @param {string} remedy
 * @returns {string | undefined}
 */
function labelOf(verdict, remedy) {
	if (!verdict) return;
	if (verdict.why === "reworded" || verdict.why === "unchanged")
		return `${verdict.why}: the lander re-anchors it at the next landing, and nothing is owed`;
	if (rowLib().isMoved(verdict))
		return `${remedy} (${verdict.why}: ${sayOutcomes(verdict.moved)})`;
	if (verdict.why === "unreplayed")
		return `${remedy} (its replay passed the ceiling)`;
	return `${remedy} (${rowLib().STAY_WHY[verdict.why]})`;
}

/**
 * @param {Tree} tree
 * @param {Record<string, GuardAnchor>} guards
 * @param {string} [rev]
 * @returns {string[]}
 */
const liveReachReads = (tree, guards, rev) =>
	readReachReads(tree.readSnapAt(rev), Object.keys(guards), entriesIn(guards));

/**
 * @param {Raise} raise
 * @param {string[]} live
 * @param {Pick<Baseline, "reachReads">} baseline
 * @param {string} anchors
 */
function checkReachReads(raise, live, baseline, anchors) {
	const drift = reachReadsDrift(live, baseline.reachReads);
	if (drift === null) return;
	raise(
		REACH_READS_TAG,
		`the files outside scripts/ that measured guards read moved since ${anchors} recorded them (${buildDriftList(drift)}), and --touched-by skips a commit touching only an unrecorded one. ${buildReachReadsRemedy(anchors)}`,
		drift,
		REACH_READS_TAG,
	);
}

/** @param {Record<string, GuardAnchor>} guards */
const findLongVerdicts = (guards) =>
	Object.entries(guards).flatMap(([rel, anchor]) =>
		/** @type {const} */ (["verdict", "selfSufficient"]).flatMap((half) => {
			const size = (anchor[half] ?? "").length;
			if (size <= VERDICT_CAP) return [];
			const message = `${rel}'s ${half} is ${size} characters, over the ${VERDICT_CAP} cap. Rewrite it as the anchors file's $comment "7" says.`;
			return [{ rel, half, size, message }];
		}),
	);

/**
 * @param {Raise} raise
 * @param {Pick<Baseline, "guards">} baseline
 */
function checkVerdictSizes(raise, baseline) {
	for (const { rel, half, size, message } of findLongVerdicts(baseline.guards))
		raise(
			"VERDICT-LONG",
			message,
			{ path: rel, half, size, cap: VERDICT_CAP },
			`VERDICT-LONG\t${rel}\t${half}`,
		);
}

/**
 * #8297
 * @param {Ctx} ctx
 * @param {Tree} tree
 * @param {Baseline} baseline
 * @param {{ only: Set<string>, rev: string }} scope
 */
function refuseLongVerdicts(ctx, tree, baseline, { only, rev }) {
	const named = Object.fromEntries(
		Object.entries(baseline.guards).filter(([rel]) => only.has(rel)),
	);
	const long = findLongVerdicts(named).filter(
		({ rel }) => readAt(tree.readSnapAt(rev), rel) !== null,
	);
	if (long.length > 0)
		ctx.usageError(
			`${long.map(({ message }) => message).join(" ")} Then re-anchor.`,
		);
}

/**
 * @param {Ctx} ctx
 * @param {string} against
 * @param {string} counted
 * @param {string[]} lines
 */
function sayFindings(ctx, against, counted, lines) {
	ctx.say(`Counted ${counted}, against ${against}.`);
	for (const line of lines) ctx.say(line);
	ctx.say(
		"  Re-measure a guard: feed it a triggering payload and read what it prints (mantahostels#886), then re-anchor.",
	);
	ctx.say(
		`  Re-anchor everything:  node ${scriptPath("check-instruction-surface.js")} --rebaseline`,
	);
	ctx.say(
		`  Re-anchor named rows only, leaving the rest reporting:  node ${scriptPath("check-instruction-surface.js")} --rebaseline --only <key>[,<key>...]  (mantahostels#2105)`,
	);
}

/**
 * @param {Map<string, string>} touched
 * @param {(file: string) => import("./lib/census-digest").Reader[]} guardsOf
 */
function readReached(touched, guardsOf) {
	/** @type {Set<string>} */
	const reached = new Set();
	/** @type {Map<string, string[]>} */
	const through = new Map();
	/** @type {Map<string, string[]>} */
	const throughUnhashed = new Map();
	for (const changed of touched.keys())
		for (const { rel, unhashed } of guardsOf(changed)) {
			reached.add(rel);
			if (rel === changed) continue;
			through.set(rel, [...(through.get(rel) ?? []), changed]);
			if (unhashed)
				throughUnhashed.set(rel, [
					...(throughUnhashed.get(rel) ?? []),
					changed,
				]);
		}
	return { reached, through, throughUnhashed };
}

/**
 * @typedef {Extract<import("./lib/census-row.mts").Verdict, { why: import("./lib/census-row.mts").MovedWhy }>} MovedVerdict
 */

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {string} rev
 * @param {Record<string, MovedVerdict>} moved
 * @param {{ through: Map<string, string[]>, anchored: Record<string, GuardAnchor> }} by
 * @returns {string[]}
 */
function warnMoved(ctx, rev, moved, { through, anchored }) {
	return Object.entries(moved).map(([rel, verdict]) => {
		const message = `${rel}'s ${sayMove(verdict, rev, anchored[rel])}, through ${(through.get(rel) ?? []).join(", ")}.`;
		ctx.warn(
			"GUARD-OUTPUT-MOVED",
			message,
			{ path: rel, payloads: verdict.payloads, why: verdict.why },
			`GUARD-OUTPUT-MOVED\t${rel}`,
		);
		return `  GUARD-OUTPUT-MOVED  ${message}`;
	});
}

/**
 * @param {Map<string, string[]>} through
 * @param {string} rel
 */
function sayThrough(through, rel) {
	const via = through.get(rel);
	return via ? ` (through ${via.join(", ")})` : "";
}

/**
 * @param {string[]} names
 * @param {string} rev
 * @param {GuardAnchor | undefined} anchor
 */
function printsDifferently(names, rev, anchor) {
	const one = names.length === 1;
	return `census payload${one ? "" : "s"} ${names.join(", ")} print${one ? "s" : ""} differently at ${rev} than at its anchor ${anchor?.anchoredAt?.slice(0, SHORT_SHA)}`;
}

/**
 * @param {MovedVerdict} verdict
 * @param {string} rev
 * @param {GuardAnchor | undefined} anchor
 */
const sayMove = (verdict, rev, anchor) =>
	`${printsDifferently(verdict.payloads, rev, anchor)}, ${verdict.why === "own-moved" ? "with its own code or a rule file it prints" : "an outcome among them"}: ${sayOutcomes(verdict.moved)}`;

/**
 * @param {string} rel
 * @param {Pick<Baseline, "guards" | "measuredAt">} baseline
 * @param {string} anchors
 */
function uncheckedRemedy(rel, baseline, anchors) {
	const row = baseline.guards[rel];
	const owed =
		Array.isArray(row?.payloads) && row.payloads.length > 0
			? "re-anchor"
			: "payloads";
	return `  ${rowLib().remedyOf(owed, [rel], { anchors, source: baseline.measuredAt?.document })}`;
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {string[]} unchecked
 * @param {Map<string, string[]>} through
 * @returns {string[]}
 */
function warnUnchecked(ctx, unchecked, through) {
	return unchecked.map((rel) => {
		const message = `${rel} carries no payloads, or no anchor commit, to replay, so whether its output moved through ${(through.get(rel) ?? []).join(", ")} went unchecked.`;
		ctx.warn(
			"GUARD-OUTPUT-UNCHECKED",
			message,
			{ path: rel },
			`GUARD-OUTPUT-UNCHECKED\t${rel}`,
		);
		return `  GUARD-OUTPUT-UNCHECKED  ${message}`;
	});
}

/**
 * @param {string} rel
 * @param {{ was: string | null, through: string[] }} row
 * @param {{ at: Snapshot, others: Snapshot[] }} sides
 */
const hasMovedOnOtherParent = (rel, { was, through }, { at, others }) =>
	others.some(
		(other) =>
			digestAt(other, rel) !== was ||
			through.some((file) => {
				const blob = at.tree?.get(file);
				return blob !== undefined && blob === other.tree?.get(file);
			}),
	);

/**
 * @param {string} rel
 * @param {GuardAnchor} anchor
 * @param {{ touched: Map<string, string>, throughUnhashed: Map<string, string[]> }} reach
 * @param {{ at: Snapshot, parent: Snapshot, others: Snapshot[] }} sides
 */
function classifyRow(
	rel,
	anchor,
	{ touched, throughUnhashed },
	{ at, parent, others },
) {
	const now = touched.get(rel) === "D" ? null : digestAt(at, rel);
	const was = digestAt(parent, rel);
	const staleBefore =
		others.length > 0 &&
		((was !== null && was !== anchor.digest) ||
			hasMovedOnOtherParent(
				rel,
				{ was, through: throughUnhashed.get(rel) ?? [] },
				{ at, others },
			));
	const { move } = rowLib().classifyTouchedRow(
		rel,
		{ was, now, unhashed: throughUnhashed.has(rel) },
		anchor.payloads,
	);
	const ownMoved =
		move === "still" || move === "unchecked" || now === null
			? true
			: rowLib().ownMovedAt(at, rel, anchor);
	return { rel, anchor, now, was, move, ownMoved, staleBefore };
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {import("./lib/git-ceiling.js").GitCeiling} ceiling
 * @returns {Snapshot[]}
 */
function readOtherParents(root, rev, ceiling) {
	const parents = String(
		ceiling.git(
			["-C", root, "rev-parse", `${rev}^@`],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
			`git rev-parse ${rev}^@`,
		),
	)
		.split("\n")
		.filter(Boolean);
	return parents
		.slice(1)
		.map((sha) => readSnapshot(root, sha, { ceiling, disk: false }));
}

/** @typedef {ReturnType<typeof classifyRow>} ClassifiedRow */

/**
 * @param {string} root
 * @param {string} rev
 * @param {Map<string, string>} touched
 * @param {object} from
 * @param {Record<string, GuardAnchor>} from.anchored
 * @param {string[]} from.reads
 * @param {import("./lib/git-ceiling.js").GitCeiling} from.ceiling
 */
function rowsTouched(root, rev, touched, { anchored, reads, ceiling }) {
	const { readersOf, liveReads, built } = guardsChangedBy(
		root,
		Object.keys(anchored),
		rev,
		{
			ceiling,
			entriesOf: entriesIn(anchored),
			reads,
			prior: { rev: `${rev}^` },
		},
	);
	const { reached, through, throughUnhashed } = readReached(touched, readersOf);
	const reachedRows = Object.entries(anchored).filter(([rel]) =>
		reached.has(rel),
	);
	/** @type {ClassifiedRow[]} */
	const rows = [];
	/** @type {{ before: Snapshot, after: Snapshot, isMerge: boolean } | null} */
	let sides = null;
	/** @type {string[] | null} */
	let readsNow = null;
	/** @type {InstanceType<typeof CeilingPassed> | null} */
	let passed = null;
	// #7886
	try {
		if (reachedRows.length > 0) {
			const at = readSnapshot(root, rev, { ceiling });
			const parent = readSnapshot(root, `${rev}^`, { ceiling, disk: false });
			const others = readOtherParents(root, rev, ceiling);
			prefetchReach(
				[at, parent, ...others].map((snap) => [snap, [...reached]]),
			);
			sides = { before: parent, after: at, isMerge: others.length > 0 };
			for (const [rel, anchor] of reachedRows)
				rows.push(
					classifyRow(
						rel,
						anchor,
						{ touched, throughUnhashed },
						{ at, parent, others },
					),
				);
		}
		readsNow = liveReads();
	} catch (e) {
		if (!(e instanceof CeilingPassed)) throw e;
		passed = e;
	}
	const classified = new Set(rows.map((r) => r.rel));
	return {
		rows,
		through,
		throughUnhashed,
		unclassified: reachedRows
			.map(([rel]) => rel)
			.filter((rel) => !classified.has(rel)),
		passed,
		readsUnchecked: passed !== null && built(),
		sides,
		liveReads: readsNow,
	};
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {ReturnType<typeof rowsTouched>} rows
 * @param {import("./lib/git-ceiling.js").GitCeiling} ceiling
 * @returns {import("./lib/census-row.mts").SettledVerdicts}
 */
function replayRows(root, rev, { rows, sides, passed }, ceiling) {
	const sha = sides?.after.commit ?? null;
	const asked = rows.filter((r) =>
		rowLib().isReplayAsked(r.move, r.now, r.anchor),
	);
	const ownMoved = new Map(asked.map((r) => [r.rel, r.ownMoved]));
	return rowLib().replayVerdicts(
		root,
		sha === null ? null : { sha, rev },
		Object.fromEntries(asked.map((r) => [r.rel, r.anchor])),
		{
			ceiling,
			passed,
			refuseFault: true,
			ownMoved: (rel) => ownMoved.get(rel) ?? true,
		},
	);
}

/**
 * #8297
 * @param {string} root
 * @param {ReturnType<typeof rowsTouched>} touched
 * @param {import("./lib/census-row.mts").SettledVerdicts} settled
 * @param {import("./lib/git-ceiling.js").GitCeiling} ceiling
 * @returns {import("./lib/census-row.mts").SettledVerdicts & { leftOwed: Set<string> }}
 */
function settleLeftOwed(root, { rows, sides }, { verdicts, passed }, ceiling) {
	if (sides === null || sides.isMerge || passed !== null)
		return { verdicts, passed, leftOwed: new Set() };
	const left = rowLib().readLeftOwed(
		root,
		sides,
		Object.fromEntries(
			rows
				.filter((r) => rowLib().isOwedWhy(verdicts[r.rel]?.why))
				.map((r) => [r.rel, r.anchor]),
		),
		ceiling,
	);
	return { verdicts, passed: left.passed, leftOwed: left.rels };
}

/**
 * @param {ReturnType<typeof rowsTouched>} touched
 * @param {ReturnType<typeof settleLeftOwed>} settled
 */
function settleTouched({ rows, sides }, { verdicts, passed, leftOwed }) {
	/** @param {ClassifiedRow} r */
	const why = (r) => verdicts[r.rel]?.why;
	const digestMoved = rows.filter((r) => r.move === "moved");
	const quiet = rows.filter((r) => r.move === "replay");
	const settledBy = (/** @type {import("./lib/census-row.mts").Why} */ w) =>
		digestMoved.filter((r) => why(r) === w).map((r) => r.rel);
	const replayed = settledBy("unchanged");
	/**
	 * @template T
	 * @param {ClassifiedRow[]} of
	 * @param {(r: ClassifiedRow) => T} pick
	 * @returns {Record<string, T>}
	 */
	const byRel = (of, pick) =>
		Object.fromEntries(of.map((r) => [r.rel, pick(r)]));
	/**
	 * @param {ClassifiedRow[]} of
	 * @param {(v: MovedVerdict) => boolean} keep
	 * @returns {Record<string, MovedVerdict>}
	 */
	const movedOf = (of, keep) =>
		Object.fromEntries(
			of.flatMap((r) => {
				const verdict = verdicts[r.rel];
				return rowLib().isMoved(verdict) && keep(verdict)
					? [[r.rel, verdict]]
					: [];
			}),
		);
	const owed = (/** @type {MovedVerdict} */ v) => rowLib().isOwedWhy(v.why);
	const reworded = {
		...movedOf(digestMoved, (v) => v.why === "reworded"),
		...movedOf(quiet, (v) => v.why === "reworded"),
	};
	const expired = digestMoved.filter(
		(r) => !replayed.includes(r.rel) && !(r.rel in reworded),
	);
	/** @param {ClassifiedRow} r */
	const isOwedHere = (r) =>
		r.now === null || !(r.staleBefore || leftOwed.has(r.rel));
	const quietOwed = movedOf(quiet, owed);
	return {
		guards: byRel(expired.filter(isOwedHere), (r) => r.anchor),
		before: byRel(rows, (r) => r.was),
		digests: byRel(digestMoved, (r) => r.now),
		moved: movedOf(quiet.filter(isOwedHere), owed),
		recheckMoved: movedOf(digestMoved, owed),
		staleBefore: [
			...expired.filter((r) => !isOwedHere(r)),
			...quiet.filter((r) => !isOwedHere(r) && r.rel in quietOwed),
		].map((r) => r.rel),
		isMerge: sides?.isMerge ?? false,
		reworded,
		replayed,
		unreplayed: quiet.filter((r) => why(r) === "unreplayed").map((r) => r.rel),
		unchecked: rows
			.filter(
				(r) =>
					r.move === "unchecked" ||
					(r.move === "replay" && rowLib().isUnchecked(why(r))),
			)
			.map((r) => r.rel),
		passed,
	};
}

/**
 * #7884
 * @param {Record<string, GuardAnchor>} guards
 */
function readEveryPayload(guards) {
	for (const [rel, row] of Object.entries(guards))
		replayLib().payloadsOf(rel, row.payloads);
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {string} root
 * @param {string} file
 * @param {Pick<Baseline, "guards" | "reachReads" | "measuredAt">} baseline
 */
function runTouched(ctx, root, file, baseline) {
	const rev = ctx.value("--touched-by", "HEAD");
	const ceiling = touchedByCeiling();
	let touched;
	try {
		touched = readTouchedBy(root, rev, ceiling);
	} catch (e) {
		if (e instanceof CeilingPassed) throw e;
		return ctx.broken(
			`git cannot list what ${rev} changed: ${errMessage(e).split("\n")[0]}`,
		);
	}
	let rows;
	let settled;
	try {
		if (touched.has(path.relative(root, file)))
			readEveryPayload(baseline.guards);
		rows = rowsTouched(root, rev, touched, {
			anchored: baseline.guards,
			reads: baseline.reachReads,
			ceiling,
		});
		settled = settleLeftOwed(
			root,
			rows,
			replayRows(root, rev, rows, ceiling),
			ceiling,
		);
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault)) throw e;
		return ctx.broken(
			`${errMessage(e)}. Fix the payload in ${path.relative(root, file)}.`,
		);
	}
	return reportTouched(
		ctx,
		{ rev, anchors: path.relative(root, file) },
		baseline,
		{ ...rows, ...settleTouched(rows, settled) },
	);
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {Record<string, GuardAnchor>} anchored
 * @param {Pick<Touched, "staleBefore" | "isMerge" | "through">} rows
 */
function sayStaleBefore(ctx, anchored, { staleBefore, isMerge, through }) {
	if (staleBefore.length === 0) return;
	ctx.say(
		isMerge
			? "This merge reached the census rows below, but each was already stale on the branch it merged into, or moved on a parent it merged, so it owes them nothing; the plain check labels each reworded or owed (#8179):"
			: "This commit reached the census rows below, but each already owed a re-measure before it and it moved none further, so it owes them nothing (#8297):",
	);
	for (const rel of staleBefore)
		ctx.say(
			`  ${rel}${sayThrough(through, rel)} (anchored ${anchored[rel]?.digest}).`,
		);
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {{ rev: string, anchors: string }} at
 * @param {Pick<Baseline, "guards" | "reachReads" | "measuredAt">} baseline
 * @param {Touched} rows
 */
function reportTouched(ctx, { rev, anchors }, baseline, rows) {
	const {
		guards,
		digests,
		through,
		throughUnhashed,
		unchecked,
		liveReads,
		moved,
		reworded,
		replayed,
		unreplayed,
		unclassified,
		passed,
		readsUnchecked,
	} = rows;
	/** @type {string[]} */
	const lines = [];
	/** @type {Raise} */
	const raise = (tag, message, detail, key) => {
		ctx.warn(tag, message, detail, key);
		lines.push(`  ${tag}  ${message}`);
	};
	checkGuards(raise, digests, { guards });
	lines.push(
		...warnMoved(ctx, rev, moved, {
			through: throughUnhashed,
			anchored: baseline.guards,
		}),
	);
	const expired = Object.keys(guards).length + Object.keys(moved).length;
	if (expired > 0) {
		ctx.say(
			"This commit changed a guard the instruction-surface census measured, or a rule file one prints (#1810, #1914):",
		);
		for (const line of lines.splice(0)) ctx.say(line);
		sayReanchors(ctx, { rev, anchors }, baseline, rows);
	}
	sayStaleBefore(ctx, baseline.guards, rows);
	sayReplayed(ctx, rev, baseline.guards, { replayed, digests });
	sayReworded(ctx, rev, baseline.guards, {
		reworded,
		through,
	});
	if (passed !== null)
		sayCeilingPassed(ctx, rev, { unreplayed, unclassified, passed });
	if (unchecked.length > 0) {
		ctx.say(
			"This commit reached a census row only through a file the digest leaves out, and the row carries no payloads, or no anchor commit, to replay (#7746):",
		);
		for (const line of warnUnchecked(ctx, unchecked, throughUnhashed))
			ctx.say(line);
		for (const rel of unchecked)
			ctx.say(uncheckedRemedy(rel, baseline, anchors));
	}
	if (liveReads !== null) checkReachReads(raise, liveReads, baseline, anchors);
	if (readsUnchecked)
		raise(
			"REACH-READS-UNCHECKED",
			"the ceiling passed before the census's reach reads were listed, so whether they moved went unchecked.",
			{},
			"REACH-READS-UNCHECKED",
		);
	for (const line of lines) ctx.say(line);
	if (ctx.findings.length === 0) return { okLine: touchedOkLine(rev, rows) };
	return touchedTally(
		expired,
		unchecked.length + unreplayed.length + unclassified.length,
	);
}

/**
 * @param {string} rev
 * @param {Pick<Touched, "replayed" | "reworded" | "staleBefore">} rows
 */
function touchedOkLine(rev, { replayed, reworded, staleBefore }) {
	const settled = replayed.length + Object.keys(reworded).length;
	if (settled > 0)
		return `${rev} left no census row owing a re-measure: ${replayed.length} replay unchanged and ${Object.keys(reworded).length} reworded, for the lander to re-anchor.`;
	if (staleBefore.length > 0)
		return `${rev} owes no census row a re-measure: the ${staleBefore.length} it reached were stale before it.`;
	return `${rev} left every guard the census measured as anchored.`;
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {string} rev
 * @param {{ unreplayed: string[], unclassified: string[], passed: InstanceType<typeof CeilingPassed> }} rows
 */
function sayCeilingPassed(ctx, rev, { unreplayed, unclassified, passed }) {
	const passedAt = passed.headline;
	if (unreplayed.length + unclassified.length === 0) {
		ctx.say(
			`${passedAt}: what settled before it is reported above, and a changed guard it did not replay stays expired (#7795).`,
		);
		return;
	}
	const doubled = 2 * envNumber(CEILING_ENV, AFTER_COMMIT_CEILING_MS);
	const rerun = `${CEILING_ENV}=${doubled} node ${scriptPath("check-instruction-surface.js")} --touched-by ${rev}`;
	ctx.say(
		`${passedAt}: what settled before it is reported above, and the rows below went unchecked (#7795, #7886). Check them with  ${rerun}`,
	);
	for (const rel of unreplayed) {
		const message = `${rel}'s payloads did not replay before the ceiling, so whether its output moved went unchecked.`;
		ctx.warn(
			"GUARD-OUTPUT-UNREPLAYED",
			message,
			{ path: rel },
			`GUARD-OUTPUT-UNREPLAYED\t${rel}`,
		);
		ctx.say(`  GUARD-OUTPUT-UNREPLAYED  ${message}`);
	}
	for (const rel of unclassified) {
		const message = `${rel} was reached, but the ceiling passed before its digest was read, so whether its guard or output moved went unchecked.`;
		ctx.warn(
			"GUARD-UNCLASSIFIED",
			message,
			{ path: rel },
			`GUARD-UNCLASSIFIED\t${rel}`,
		);
		ctx.say(`  GUARD-UNCLASSIFIED  ${message}`);
	}
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {string} rev
 * @param {Record<string, GuardAnchor>} anchored
 * @param {Pick<Touched, "replayed" | "digests">} rows
 */
function sayReplayed(ctx, rev, anchored, { replayed, digests }) {
	if (replayed.length === 0) return;
	ctx.say(
		"This commit changed a census row's guard, but its payloads print as they did at its anchor commit, so the lander re-anchors it on landing (#7775):", // ruling:R7738-917
	);
	for (const rel of replayed)
		ctx.say(
			`  ${rel} (anchored ${anchored[rel]?.digest}, now ${digests[rel]}): its payloads print the same at ${rev} as at its anchor ${anchored[rel]?.anchoredAt?.slice(0, SHORT_SHA)}. No re-measure is owed.`,
		);
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {string} rev
 * @param {Record<string, GuardAnchor>} anchored
 * @param {{ reworded: Touched["reworded"], through: Map<string, string[]> }} rows
 */
function sayReworded(ctx, rev, anchored, { reworded, through }) {
	const rels = Object.keys(reworded);
	if (rels.length === 0) return;
	ctx.say(
		"This commit moved only the wording of the census rows below, no outcome and not their own code, so the lander re-anchors them on landing and nothing is owed (#8179):", // ruling:R7738-917
	);
	for (const rel of rels) {
		const verdict = reworded[rel];
		if (verdict)
			ctx.say(
				`  ${rel}${sayThrough(through, rel)}: ${printsDifferently(verdict.payloads, rev, anchored[rel])}, each with the outcome it had.`,
			);
	}
}

/**
 * @param {number} expired
 * @param {number} unchecked
 */
function touchedTally(expired, unchecked) {
	const count = expired + unchecked;
	if (count === 0)
		return { noun: "census record this commit left stale", count: 1 };
	/** @type {string[]} */
	const what = [];
	if (expired > 0) what.push("expired");
	if (unchecked > 0) what.push("left unchecked");
	return { noun: `census row this commit ${what.join(" or ")}`, count };
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {{ rev: string, anchors: string }} at
 * @param {{ measuredAt?: { document?: string } }} baseline
 * @param {Touched} rows
 */
function sayReanchors(
	ctx,
	{ rev, anchors },
	baseline,
	{ guards, digests, before, through, moved, recheckMoved },
) {
	for (const rel of Object.keys(guards)) {
		const reanchor = rowLib().rebaselineCommand([rel]);
		if (digests[rel] === null) {
			ctx.say(
				`  ${rel} is gone: drop its row with  ${reanchor}  and commit ${anchors}. If it moved, measure it at its new path and add a row there.`,
			);
			continue;
		}
		const since =
			before[rel] === guards[rel]?.digest
				? "one aimed at what you changed"
				: "one aimed at every change since its row was anchored, which was already stale before this commit";
		const verdict = recheckMoved[rel];
		const replayed = verdict
			? ` Its ${sayMove(verdict, rev, guards[rel])}, so the lander will not re-anchor it.`
			: "";
		ctx.say(
			`  Once your changes to ${rel}${sayThrough(through, rel)} are done, re-measure it: feed it its payload from ${baseline.measuredAt?.document ?? "the census"} Part 2 and ${since}; rewrite its row in ${anchors} from what it prints; commit your change without ${anchors}, then re-anchor that row alone with  ${reanchor}  and commit ${anchors}.${replayed}`,
		);
	}
	for (const rel of Object.keys(moved))
		ctx.say(`  ${rowLib().remedyOf("verdict", [rel], { anchors })}`);
}

/**
 * @param {Ctx} ctx
 * @param {string} at
 * @param {import("./lib/census-reanchor.mts").Stay<GuardAnchor>[]} stays
 * @returns {string[]}
 */
function warnStays(ctx, at, stays) {
	return stays.map(({ rel, row: anchor, now, why, payloads, moved, fault }) => {
		const reason = rowLib().isOwedWhy(why)
			? `${printsDifferently(payloads ?? [], at, anchor)}: ${sayOutcomes(moved ?? [])}${why === "own-moved" ? ", its own code or a rule file it prints moved with them" : ""}`
			: `${rowLib().STAY_WHY[why]}${fault ? ` (${fault})` : ""}`;
		const message = `${rel} has changed since it was measured (anchored ${anchor.digest}, now ${now ?? "gone"}), and no replay re-anchors it: ${reason}. Its verdict — ${verdictOf(anchor)} — is unverified until the guard is fed a triggering payload again.`;
		ctx.warn(
			"GUARD-CHANGED",
			message,
			{ path: rel, why, payloads },
			`GUARD-CHANGED\t${rel}`,
		);
		return `  GUARD-CHANGED  ${message}`;
	});
}

/**
 * @param {import("./lib/census-replay.mts").MovedPayload[]} moved
 * @returns {string}
 */
function sayOutcomes(moved) {
	const { outcomeText } = replayLib();
	return moved
		.map(({ name, was, now }) => {
			const a = outcomeText(was);
			const b = outcomeText(now);
			return a === b
				? `${name} still ${a}, its wording moved`
				: `${name} from ${a} to ${b}`;
		})
		.join("; ");
}

/**
 * @param {Ctx} ctx
 * @param {string} at
 * @param {import("./lib/census-reanchor.mts").Stay<GuardAnchor>[]} stays
 */
function sayFailsOpen(ctx, at, stays) {
	const { isRefusal } = replayLib();
	const {
		FAILS_OPEN_TAG,
		NOW_PASS_AT,
	} = require("./lib/census-fails-open-issue.mts");
	for (const { rel, row, moved } of stays) {
		const opened = (moved ?? []).filter(
			({ was, now }) => isRefusal(was) && !isRefusal(now),
		);
		if (opened.length === 0) continue;
		ctx.say(
			`${FAILS_OPEN_TAG}${rel}: ${opened.length === 1 ? "a payload it refused" : "payloads it refused"} at its anchor ${row.anchoredAt?.slice(0, SHORT_SHA)}${NOW_PASS_AT}${at}: ${sayOutcomes(opened)}.`,
		);
	}
}

/**
 * @param {Ctx} ctx
 * @param {string} root
 * @param {string} file
 * @param {Baseline} baseline
 */
function runReanchorReplayed(ctx, root, file, baseline) {
	const anchors = path.relative(root, file);
	const head = readAt(readSnapshot(root, "HEAD", { disk: false }), anchors);
	const disk = fs.readFileSync(file);
	if (head === null || !head.equals(disk))
		return ctx.broken(
			`${anchors} differs from HEAD's: a replay re-anchor rewrites the committed file, so commit or discard that change first.`,
		);
	const ceiling = buildGitCeiling({
		label: "--reanchor-replayed",
		ms: envNumber("WFC_REANCHOR_REPLAY_CEILING_MS", REANCHOR_REPLAY_CEILING_MS),
	});
	let out;
	try {
		out = reanchorLib().reanchorReplayed(root, baseline.guards, { ceiling });
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault)) throw e;
		return ctx.broken(`${errMessage(e)}. Fix the payload in ${anchors}.`);
	}
	const { sha, guards, reanchored, reworded, backfilled, stays } = out;
	const at = sha.slice(0, SHORT_SHA);
	if (reanchored.length + reworded.length + backfilled.length > 0)
		writeFileAtomic(
			file,
			`${JSON.stringify({ ...baseline, guards }, null, "\t")}\n`,
		);
	if (reanchored.length > 0)
		ctx.say(
			`Re-anchored at ${at}, its payloads printing as they did at its anchor commit (#7767): ${reanchored.join(", ")}.`,
		);
	if (reworded.length > 0)
		ctx.say(
			`Re-anchored at ${at} and marked reworded, its payloads' wording moved but no outcome did, and neither its own code nor a rule file it prints (#8179): ${reworded.join(", ")}.`,
		);
	if (backfilled.length > 0)
		ctx.say(
			`Own digest written for ${backfilled.length} fresh row(s) that lacked one: ${backfilled.join(", ")}.`,
		);
	sayFailsOpen(ctx, at, stays);
	const lines = warnStays(ctx, at, stays);
	if (stays.length > 0)
		sayFindings(
			ctx,
			`${baseline.measuredAt?.document ?? "the instruction-surface census"} as anchored in ${anchors}`,
			`${Object.keys(guards).length} measured guards at ${at}`,
			lines,
		);
	const settled = reanchored.length + reworded.length;
	const data = { reanchored, reworded, backfilled };
	if (ctx.findings.length === 0)
		return {
			okLine:
				settled > 0
					? `re-anchored ${settled} census row(s) at ${at} on a replay unchanged or reworded; none stays expired.`
					: `no census row is expired at ${at}.`,
			data,
		};
	return {
		noun: "census row a replay leaves expired",
		count: stays.length,
		data,
	};
}

const REBASELINE_ONLY_FLAGS = ["--at", "--only", "--no-claim"];
const REPORT_MODES = ["--touched-by", "--rebaseline", "--reanchor-replayed"];

/** @param {import("./lib/check").Ctx} ctx */
function refuseFlagClashes(ctx) {
	const modes = REPORT_MODES.filter((f) => ctx.has(f));
	if (modes.length > 1)
		ctx.usageError(`${modes.join(" and ")} are separate modes; pass one.`);
	if (ctx.has("--rebaseline")) return;
	const flag = REBASELINE_ONLY_FLAGS.find((f) => ctx.has(f));
	if (!flag) return;
	if (ctx.has("--touched-by"))
		ctx.usageError(
			`${flag} shapes a re-anchor, which --touched-by never runs: it reports on the revision it names.`,
		);
	const checkout =
		flag === "--at"
			? " The plain check reads HEAD and the working tree, never another revision: to check an older tree, check it out (git worktree add) and run the check there."
			: "";
	ctx.usageError(
		`${flag} shapes a re-anchor, so it takes --rebaseline.${checkout}`,
	);
}

/** @type {import("./lib/check").CheckSpec} */
const SPEC = {
	name: "instruction-surface",
	usage: `node check-instruction-surface.js [--root <dir>] [--baseline <file>] [--threshold <pct>] [--json] [--warn] | --touched-by <rev> (a ${TOUCHED_BY_CEILING_MS / 1000}s ceiling, ${AFTER_COMMIT_CEILING_MS / 1000}s after a commit) | --rebaseline [--at <rev>] [--no-claim] [--only <key>[,<key>...]] | --reanchor-replayed`,
	valueFlags: [
		"--root",
		"--baseline",
		"--threshold",
		"--at",
		"--only",
		"--touched-by",
	],
	flags: ["--no-claim", "--rebaseline", "--reanchor-replayed"],
	run(ctx) {
		try {
			return runChecks(ctx);
		} catch (e) {
			if (e instanceof DigestUnavailable || e instanceof CeilingPassed)
				return ctx.broken(e.message);
			throw e;
		}
	},
};

/** @param {import("./lib/check").Ctx} ctx */
function runChecks(ctx) {
	const root = path.resolve(ctx.value("--root", process.cwd()));
	const file = path.resolve(root, ctx.value("--baseline", SURFACE_ANCHORS));
	const threshold = Number(
		ctx.value("--threshold", String(DEFAULT_THRESHOLD_PCT)),
	);
	if (!Number.isFinite(threshold) || threshold <= 0)
		ctx.usageError(`--threshold must be a positive number, got ${threshold}`);

	refuseFlagClashes(ctx);

	const baseline = readBaseline(ctx, file);

	if (ctx.has("--touched-by")) return runTouched(ctx, root, file, baseline);
	if (ctx.has("--reanchor-replayed"))
		return runReanchorReplayed(ctx, root, file, baseline);
	const tree = openTree(root);
	if (ctx.has("--rebaseline")) return runRebaseline(ctx, tree, file, baseline);

	/** @type {string[]} */
	const lines = [];
	/** @type {Raise} */
	const raise = (tag, message, detail, key) => {
		ctx.warn(tag, message, detail, key);
		lines.push(`  ${tag}  ${message}`);
	};

	const hooks = hookCounts(ctx, tree);
	const hookCommands = readHookCommands(ctx, tree);
	const skills = skillCounts(tree);
	const pool = readPoolSizes(tree, baseline.poolFiles);
	const digests = guardDigests(tree, baseline.guards);

	const data = {
		hooks: { live: hooks, baseline: baseline.hooks },
		hookCommands: { live: hookCommands, baseline: baseline.hookCommands },
		skills: { live: skills, baseline: baseline.skills },
		pool: { live: pool, baseline: baseline.poolFiles, threshold },
		measuredAt: baseline.measuredAt,
	};

	checkHookCounts(
		raise,
		hooks,
		baseline,
		tree
			.readHookSourcesAt()
			.map((source) => path.relative(root, source.file))
			.join(" and "),
	);

	const liveCommandCount = Object.keys(hookCommands).length;
	if (liveCommandCount !== hooks.total)
		raise(
			"HOOK-COMMAND-COUNT",
			`${liveCommandCount} distinct hook-command keys against ${hooks.total} hook entries — a collision (two entries with the same event, script and condition) or a command with no recognisable script path dropped at least one entry.`,
			{ live: liveCommandCount, hooks: hooks.total },
			"HOOK-COMMAND-COUNT",
		);

	const reportedMoves = checkHookCommandsGone(raise, hookCommands, baseline);

	checkHookCommandsNew(raise, hookCommands, baseline, reportedMoves);

	checkSkillCounts(raise, skills, baseline);

	checkPoolFiles(raise, pool, baseline, threshold);

	checkGuards(raise, digests, baseline, labelStale(tree, baseline, digests));

	checkReachReads(
		raise,
		liveReachReads(tree, baseline.guards),
		baseline,
		path.relative(root, file),
	);

	checkVerdictSizes(raise, baseline);

	const counted = `${hooks.total} hook entries, ${skills.distinct} skill directories, ${Object.keys(baseline.guards).length} measured guards, ${Object.keys(baseline.poolFiles).length} pool files`;
	if (ctx.findings.length === 0)
		return {
			okLine: `census still holds: ${counted} (measured ${baseline.measuredAt?.date ?? "unknown"}, ${baseline.measuredAt?.census ?? "mantahostels#1716"}).`,
			data,
		};

	sayFindings(
		ctx,
		`${baseline.measuredAt?.document ?? "the instruction-surface census"} as anchored in ${path.relative(root, file)}`,
		counted,
		lines,
	);
	return { noun: "expired census row", count: ctx.findings.length, data };
}

module.exports = { SPEC };
if (require.main === module) runCheck(SPEC);
