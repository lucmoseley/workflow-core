const { SHORT_SHA } = require("./git.js");
const { byCodeUnit } = require("./by-code-unit.js");
const { CeilingPassed, NO_CEILING } = require("./git-ceiling.js");
const { asObject } = require("./json-shape.mts");
const { writeFd } = require("./write-fd.js");
const { buildBareCitationGrep } = require("./cited-issues.js");
const { AnchorsFault, SURFACE_ANCHORS } = require("./surface-anchors-file.mts");
const {
	GIT_MAX_BUFFER,
	REACH_READS,
	buildDriftList,
	buildReachReadsRemedy,
	digestAt,
	entriesIn,
	parseReachReads,
	readAt,
	readReachReads,
	readSnapshot,
	reachReadsDrift,
} = require("./census-digest.js");

const replayLib = () => require("./census-replay.mts");
const rowLib = () => require("./census-row.mts");
const commitLib = () => require("./census-commit.mts");

/**
 * @typedef {import("./census-digest.js").Snapshot} Snapshot
 * @typedef {import("./census-digest.js").CensusReadOpts} CensusReadOpts
 * @typedef {import("./census-digest.js").ReadsDrift} ReadsDrift
 */

/**
 * @typedef {{ digest: string, ownDigest?: string, anchoredAt?: string, verdictKey: string, payloads: unknown }} AnchorRow
 * @typedef {import("./census-row.mts").MovedWhy} MovedWhy
 * @typedef {import("./census-replay.mts").MovedPayload} MovedPayload
 * @typedef {{ why: MovedWhy, moved: MovedPayload[] }} MovedClass
 * @typedef {({ kind: "moved", sha: string } & MovedClass) | { kind: "unchecked", sha: string }} QuietAt
 * @typedef {{ rel: string, kind: "unanchored", class?: MovedClass } | ({ rel: string } & QuietAt)} ExpiredRow
 * @typedef {{ sha: string, rows: string[], libraries: string[] }} RewordedAt
 * @typedef {{ rows: ExpiredRow[], reads: ReadsDrift | null, reworded: RewordedAt[] }} CensusExpiry
 * @typedef {import("./census-commit.mts").CommitReach} CommitReach
 * @typedef {import("./census-commit.mts").CommitRow<AnchorRow>} CommitRow
 * @typedef {{ commit: CommitReach, quiet: CommitRow[] }} QuietCommit
 */

/** @returns {CensusExpiry} */
const nothingExpired = () => ({ rows: [], reads: null, reworded: [] });

/**
 * @param {string} root
 * @param {{ guards: Record<string, AnchorRow>, reads: string[] }} anchors
 * @param {number} n
 * @param {Pick<CensusReadOpts, "ceiling"> & { since: string }} opts
 * @returns {CensusExpiry}
 */
function readExpiryByTicket(
	root,
	{ guards, reads },
	n,
	{ since, ceiling = NO_CEILING },
) {
	const rels = Object.keys(guards);
	if (rels.length === 0) return nothingExpired();
	/** @param {string[]} args */
	const git = (args) =>
		String(
			ceiling.git(
				["-C", root, ...args],
				{
					encoding: "utf8",
					maxBuffer: GIT_MAX_BUFFER,
					stdio: ["ignore", "pipe", "pipe"],
				},
				`git ${args[0]}`,
			),
		);
	// #1913
	const shas = git([
		"log",
		"-E",
		`--grep=${buildBareCitationGrep(n)}`,
		// #5947
		`--since=${since}`,
		"--format=%H",
		"HEAD",
	])
		.split("\n")
		.filter(Boolean);
	if (shas.length === 0) return nothingExpired();
	const log = git([
		"log",
		"--no-walk=unsorted",
		"--format=%x00%H %P",
		"--name-only",
		"--no-renames",
		...shas,
	]);
	/** @type {Snapshot | undefined} */
	let head;
	const headSnap = () => {
		head ??= readSnapshot(root, "HEAD", { ceiling });
		return head;
	};
	const { commits, reachBuilt } = readCommitsReaching(
		root,
		log,
		{ guards, reads },
		ceiling,
	);
	// #7726 #7820
	const live =
		reachBuilt || commits.length > 0
			? readReachReads(headSnap(), rels, entriesIn(guards))
			: null;
	const drift = live === null ? null : reachReadsDrift(live, reads);
	if (commits.length === 0) return { rows: [], reads: drift, reworded: [] };
	const reached = [...new Set(commits.flatMap((c) => c.rels))];
	commitLib().prefetchCommits(commits, [[headSnap(), reached]]);
	const { changed, quiet } = splitByDigest(commits, guards);
	const expired = rels.filter(
		(rel) =>
			changed.has(rel) &&
			rowLib().isExpired(guards[rel] ?? {}, digestAt(headSnap(), rel)),
	);
	const { unanchored, digestMoved } = settleExpired(
		root,
		{ head: headSnap(), guards, changed },
		expired,
		ceiling,
	);
	/** @type {Set<string>} */
	const reworded = new Set();
	const moved = readRowsMovedOrNone(root, guards, quiet, {
		skip: new Set(digestMoved),
		refusing: unanchored.size > 0,
		ceiling,
		reworded,
	});
	/** @type {ExpiredRow[]} */
	const rows = [];
	for (const rel of rels) {
		const left = unanchored.get(rel);
		if (left === "reworded") reworded.add(rel);
		else if (left !== undefined)
			rows.push({
				rel,
				kind: "unanchored",
				...(left !== null && { class: left }),
			});
		const at = moved.get(rel);
		if (at !== undefined && left === undefined) rows.push({ rel, ...at });
	}
	return {
		rows,
		reads: drift,
		reworded: rewordedAt(commits, reworded),
	};
}

/**
 * @param {CommitReach[]} commits
 * @param {Set<string>} reworded
 * @returns {RewordedAt[]}
 */
function rewordedAt(commits, reworded) {
	return commits.flatMap(({ rev: sha, rels, through }) => {
		const rows = rels.filter((rel) => reworded.has(rel));
		if (rows.length === 0) return [];
		const libraries = [
			...new Set(rows.flatMap((rel) => through.get(rel) ?? [])),
		].sort(byCodeUnit);
		return [{ sha, rows, libraries }];
	});
}

/**
 * #7775
 * @param {string} root
 * @param {{ head: Snapshot, guards: Record<string, AnchorRow> }} at
 * @param {string[]} rels
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {Map<string, MovedClass | "reworded" | null>}
 */
function stillUnanchored(root, { head, guards }, rels, ceiling) {
	/** @type {Map<string, MovedClass | "reworded" | null>} */
	const left = new Map(rels.map((rel) => [rel, null]));
	if (rels.length === 0 || head.commit === null) return left;
	const live = rels.filter((rel) => digestAt(head, rel) !== null);
	try {
		const { verdicts, passed } = rowLib().replayFromAnchor(
			root,
			{ tip: head, rev: "HEAD" },
			Object.fromEntries(live.map((rel) => [rel, guards[rel] ?? {}])),
			{ ceiling, refuseFault: true },
		);
		if (passed) return left;
		for (const rel of rels) {
			const verdict = verdicts[rel];
			if (verdict?.why === "unchanged") left.delete(rel);
			else if (verdict?.why === "reworded") left.set(rel, "reworded");
			else if (rowLib().isMoved(verdict))
				left.set(rel, { why: verdict.why, moved: verdict.moved });
		}
		return left;
	} catch (e) {
		if (!(isUnfinished(e) || e instanceof CeilingPassed)) throw e;
		return left;
	}
}

/**
 * @param {string} root
 * @param {{ head: Snapshot, guards: Record<string, AnchorRow>, changed: Map<string, CommitReach[]> }} at
 * @param {string[]} expired
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 */
function settleExpired(root, { head, guards, changed }, expired, ceiling) {
	const unanchored = stillUnanchored(root, { head, guards }, expired, ceiling);
	const leftOwed = readRowsLeftOwed(root, changed, unanchored, ceiling);
	for (const rel of leftOwed) unanchored.delete(rel);
	return {
		unanchored,
		digestMoved: expired.filter((rel) => !leftOwed.has(rel)),
	};
}

/**
 * @param {string} root
 * @param {Map<string, CommitReach[]>} changed
 * @param {Map<string, MovedClass | "reworded" | null>} unanchored
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {Set<string>}
 */
function readRowsLeftOwed(root, changed, unanchored, ceiling) {
	/** @param {MovedClass["why"]} why */
	const movedBy = (why) =>
		[...unanchored].flatMap(([rel, at]) =>
			at !== null && at !== "reworded" && at.why === why ? [rel] : [],
		);
	const { readMovedNone, readLeftOwed } = commitLib();
	return new Set([
		...keptByEveryMover(changed, movedBy("outcome-moved"), (commit, rows) =>
			readMovedNone(root, commit, rows, { ceiling }),
		),
		...keptByEveryMover(changed, movedBy("own-moved"), (commit, rows) =>
			readLeftOwed(root, commit, rows, ceiling),
		),
	]);
}

/**
 * @param {Map<string, CommitReach[]>} changed
 * @param {string[]} rels
 * @param {(commit: CommitReach, rows: Record<string, AnchorRow>) => { rels: Set<string> }} keep
 * @returns {Set<string>}
 */
function keptByEveryMover(changed, rels, keep) {
	const left = new Set(rels);
	const movers = new Set(rels.flatMap((rel) => changed.get(rel) ?? []));
	for (const commit of movers) {
		const moved = [...left].filter((rel) => changed.get(rel)?.includes(commit));
		if (moved.length === 0) continue;
		const was = readAnchorRowsAt(commit.before) ?? {};
		const rows = Object.fromEntries(
			moved.flatMap((rel) => {
				const row = was[rel];
				return row ? [[rel, row]] : [];
			}),
		);
		const kept = keep(commit, rows).rels;
		for (const rel of moved) if (!kept.has(rel)) left.delete(rel);
	}
	return left;
}

/**
 * #7813
 * @param {string} root
 * @param {string} log
 * @param {import("./census-commit.mts").Census<AnchorRow>} census
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {{ commits: CommitReach[], reachBuilt: boolean }}
 */
function readCommitsReaching(root, log, census, ceiling) {
	const reaches = log
		.split("\0")
		.slice(1)
		.flatMap((entry) => {
			const [ids = "", ...files] = entry.split("\n").filter(Boolean);
			const [rev, ...parents] = ids.split(" ").filter(Boolean);
			if (rev === undefined) return [];
			const commit = { rev, files, parents };
			return [commitLib().readReach(root, commit, census, ceiling)];
		});
	return {
		commits: reaches.filter(({ rels }) => rels.length > 0),
		reachBuilt: reaches.some(({ built }) => built()),
	};
}

/**
 * @param {CommitReach[]} commits
 * @param {Record<string, AnchorRow>} guards
 * @returns {{ changed: Map<string, CommitReach[]>, quiet: QuietCommit[] }}
 */
function splitByDigest(commits, guards) {
	/** @type {Map<string, CommitReach[]>} */
	const changed = new Map();
	/** @type {QuietCommit[]} */
	const quiet = [];
	for (const commit of commits) {
		/** @type {CommitRow[]} */
		const rows = [];
		for (const row of commitLib().classifyReach(commit, guards)) {
			if (row.move === "moved")
				changed.set(row.rel, [...(changed.get(row.rel) ?? []), commit]);
			else if (row.move !== "still") rows.push(row);
		}
		if (rows.length > 0) quiet.push({ commit, quiet: rows });
	}
	return { changed, quiet };
}

/**
 * #7997
 * @param {string} root
 * @param {Record<string, AnchorRow>} guards
 * @param {QuietCommit[]} commits
 * @param {{ skip: Set<string>, refusing: boolean, ceiling: import("./git-ceiling.js").GitCeiling, reworded: Set<string> }} opts
 * @returns {Map<string, QuietAt>}
 */
function readRowsMovedOrNone(root, guards, commits, opts) {
	try {
		return readRowsMoved(root, guards, commits, opts);
	} catch (e) {
		if (!opts.refusing || !(e instanceof replayLib().PayloadFault)) throw e;
		return new Map();
	}
}

/**
 * @param {string} root
 * @param {Record<string, AnchorRow>} guards
 * @param {QuietCommit[]} commits
 * @param {{ skip: Set<string>, ceiling: import("./git-ceiling.js").GitCeiling, reworded: Set<string> }} opts
 * @returns {Map<string, QuietAt>}
 */
function readRowsMoved(root, guards, commits, { skip, ceiling, reworded }) {
	/** @type {Map<string, QuietAt>} */
	const moved = new Map();
	for (const { commit, quiet } of commits) {
		const was = readAnchorRowsAt(commit.before);
		const open = quiet.filter(
			({ rel }) =>
				!skip.has(rel) &&
				!moved.has(rel) &&
				!isVerdictRewritten(was, guards, rel),
		);
		const verdicts = commitLib().settleQuietMoves(root, commit, open, ceiling);
		for (const [rel, verdict] of Object.entries(verdicts)) {
			if (verdict.why === "reworded") reworded.add(rel);
			const at = quietAtOf(commit.rev, verdict);
			if (at) moved.set(rel, at);
		}
	}
	return moved;
}

/**
 * #7477 #7998
 * @param {Record<string, AnchorRow> | null} was
 * @param {Record<string, AnchorRow>} guards
 * @param {string} rel
 */
const isVerdictRewritten = (was, guards, rel) =>
	was !== null && was[rel]?.verdictKey !== guards[rel]?.verdictKey;

/**
 * @param {string} sha
 * @param {import("./census-row.mts").Verdict} verdict
 * @returns {QuietAt | null}
 */
function quietAtOf(sha, verdict) {
	if (verdict.why === "unchanged" || verdict.why === "reworded") return null;
	if (rowLib().isMoved(verdict))
		return { kind: "moved", sha, why: verdict.why, moved: verdict.moved };
	return { kind: "unchecked", sha };
}

/**
 * @param {Snapshot} snap
 * @returns {Record<string, AnchorRow> | null}
 */
function readAnchorRowsAt(snap) {
	const bytes = readAt(snap, SURFACE_ANCHORS);
	if (bytes === null) return {};
	try {
		return parseAnchorGuards(parseAnchorsBytes(bytes));
	} catch (e) {
		if (!(e instanceof AnchorsFault)) throw e;
		return null;
	}
}

/**
 * @param {Buffer} bytes
 * @returns {unknown}
 */
function parseAnchorsBytes(bytes) {
	try {
		return JSON.parse(bytes.toString("utf8"));
	} catch (e) {
		throw new AnchorsFault(
			`${SURFACE_ANCHORS} will not parse: ${e instanceof Error ? e.message : String(e)}`,
			{ cause: e },
		);
	}
}

/**
 * @param {string} root
 * @param {number} n
 * @param {Pick<CensusReadOpts, "ceiling"> & { since: string }} opts
 * @returns {CensusExpiry}
 */
function readCensusExpiry(root, n, opts) {
	if (Number.isNaN(Date.parse(opts.since)))
		throw new Error(
			`#${n} gives no creation time to bound its commit walk (${opts.since || "none"})`,
		);
	const bytes = readAt(
		readSnapshot(root, "HEAD", { ...opts, disk: false }),
		SURFACE_ANCHORS,
	);
	if (bytes === null) return nothingExpired();
	const raw = parseAnchorsBytes(bytes);
	return readExpiryByTicket(
		root,
		{ guards: parseAnchorGuards(raw), reads: parseReachReads(raw) },
		n,
		opts,
	);
}

/**
 * @param {unknown} raw
 * @returns {Record<string, AnchorRow>}
 */
function parseAnchorGuards(raw) {
	const anchors = asObject(raw);
	if (anchors === null)
		throw new AnchorsFault(`${SURFACE_ANCHORS} is not a JSON object`);
	const guards = asObject(anchors.guards ?? {});
	if (guards === null)
		throw new AnchorsFault(`${SURFACE_ANCHORS}'s guards is not a JSON object`);
	/** @type {Record<string, AnchorRow>} */
	const out = {};
	for (const [rel, value] of Object.entries(guards)) {
		const row = asObject(value);
		const digest = row?.digest;
		if (typeof digest !== "string")
			throw new AnchorsFault(`${SURFACE_ANCHORS} gives ${rel} no digest`);
		const anchoredAt = row?.anchoredAt;
		const ownDigest = row?.ownDigest;
		out[rel] = {
			digest,
			...(typeof ownDigest === "string" && { ownDigest }),
			...(typeof anchoredAt === "string" && { anchoredAt }),
			verdictKey: JSON.stringify([row?.verdict, row?.selfSufficient]),
			payloads: row?.payloads,
		};
	}
	return out;
}

/**
 * @param {MovedClass} at
 * @returns {string}
 */
function sayClass({ why, moved }) {
	const { outcomeText } = replayLib();
	return `${why}: ${moved
		.map(({ name, was, now }) => {
			const a = outcomeText(was);
			const b = outcomeText(now);
			return a === b
				? `${name} still ${a}, wording moved`
				: `${name} ${a} at its anchor, ${b} now`;
		})
		.join("; ")}`;
}

/**
 * @param {number} n
 * @param {{ rel: string, class?: MovedClass }[]} unanchored
 */
function buildUnanchoredPart(n, unanchored) {
	const one = unanchored.length === 1;
	return `#${n}'s commits changed what ${unanchored.length} guard${one ? "" : "s"} the instruction-surface census measured print${one ? "s" : ""}, and ${one ? "its row is" : "their rows are"} not re-anchored:\n${unanchored.map((r) => `  ${r.rel}${r.class ? `: ${sayClass(r.class)}` : ""}`).join("\n")}\n${rowLib().remedyOf(
		"re-anchor",
		unanchored.map(({ rel }) => rel),
		{ anchors: SURFACE_ANCHORS, pointer: true },
	)}`;
}

/**
 * @param {number} n
 * @param {({ rel: string, sha: string } & MovedClass)[]} moved
 */
function buildMovedPart(n, moved) {
	const one = moved.length === 1;
	return `#${n}'s commits changed what ${moved.length} census row${one ? "'s" : "s'"} payloads print through a file the digest leaves out, and ${one ? "its verdict was" : "their verdicts were"} not rewritten since:\n${moved.map((m) => `  ${m.rel} at ${m.sha.slice(0, SHORT_SHA)}: ${sayClass(m)}`).join("\n")}\n${rowLib().remedyOf(
		"verdict",
		moved.map(({ rel }) => rel),
		{ anchors: SURFACE_ANCHORS, pointer: true },
	)}`;
}

/**
 * @param {number} n
 * @param {{ rel: string, sha: string }[]} unchecked
 */
function buildUncheckedPart(n, unchecked) {
	const one = unchecked.length === 1;
	return `#${n}'s commits reached ${unchecked.length} census row${one ? "" : "s"} only through a file the digest leaves out, and ${one ? "it carries" : "they carry"} no payloads to replay, so whether ${one ? "its" : "their"} output moved went unchecked:\n${unchecked.map(({ rel, sha }) => `  ${rel} at ${sha.slice(0, SHORT_SHA)}`).join("\n")}\n${rowLib().remedyOf(
		"payloads",
		unchecked.map(({ rel }) => rel),
		{ anchors: SURFACE_ANCHORS, pointer: true },
	)}`;
}

/** @param {ReadsDrift} drift */
const buildReadsPart = (drift) =>
	`The files outside scripts/ that measured guards read at HEAD differ from the ${REACH_READS} ${SURFACE_ANCHORS} records (${buildDriftList(drift)}), so --touched-by skips a commit touching only an unrecorded one. ${buildReachReadsRemedy(SURFACE_ANCHORS)}`;

/**
 * @param {number} n
 * @param {CensusExpiry} expiry
 * @returns {string}
 */
function censusRefusal(n, { rows, reads }) {
	const unanchored = rows.flatMap((r) => (r.kind === "unanchored" ? [r] : []));
	const moved = rows.flatMap((r) => (r.kind === "moved" ? [r] : []));
	const unchecked = rows.flatMap((r) => (r.kind === "unchecked" ? [r] : []));
	const parts = [
		...(unanchored.length > 0 ? [buildUnanchoredPart(n, unanchored)] : []),
		...(moved.length > 0 ? [buildMovedPart(n, moved)] : []),
		...(unchecked.length > 0 ? [buildUncheckedPart(n, unchecked)] : []),
		...(reads === null ? [] : [buildReadsPart(reads)]),
	];
	return parts.join("\n");
}

/**
 * @param {unknown} e
 * @returns {e is Error}
 */
const isContentFault = (e) =>
	e instanceof replayLib().PayloadFault && !e.unfinished;

/** @param {unknown} e */
const isUnfinished = (e) =>
	e instanceof replayLib().PayloadFault && e.unfinished;

/** @param {string} sha @param {string} rel */
const rewordedKey = (sha, rel) => `${sha}\0${rel}`;

/** @type {import("./shadow-log.mts").ShadowLog} */
const REWORDED_LOG = {
	file: "census-reworded-shadow.jsonl",
	keysOf: ({ sha, rows }) =>
		Array.isArray(rows)
			? rows.map((rel) => rewordedKey(String(sha), String(rel)))
			: [],
	say: (why) => writeFd(2, `census ${why}\n`),
};

/**
 * #8179 #8064
 * @param {string} root
 * @param {number} n
 * @param {RewordedAt[]} reworded
 */
function logReworded(root, n, reworded) {
	if (reworded.length === 0) return;
	const { appendShadowRows } = require("./shadow-log.mts");
	appendShadowRows(root, REWORDED_LOG, (seen) =>
		reworded.flatMap(({ sha, rows, libraries }) => {
			const fresh = rows.filter((rel) => !seen.has(rewordedKey(sha, rel)));
			return fresh.length > 0
				? [{ sha, ticket: n, rows: fresh, libraries }]
				: [];
		}),
	);
}

/**
 * #7998
 * @param {string} root
 * @param {number} n
 * @param {Pick<CensusReadOpts, "ceiling"> & { since: string }} opts
 * @returns {import("./issue-close.js").Refusal}
 */
function readCensusRefusal(root, n, opts) {
	try {
		const expiry = readCensusExpiry(root, n, opts);
		const refusal = censusRefusal(n, expiry);
		return refusal
			? { refusal }
			: { refusal, onPass: () => logReworded(root, n, expiry.reworded) };
	} catch (e) {
		if (!(e instanceof AnchorsFault || isContentFault(e))) throw e;
		return {
			refusal: `#${n}'s census check cannot run, so whether its commits expired a census row is unknown: ${e.message}\nFix it and commit the fix.`,
		};
	}
}

module.exports = { readCensusRefusal };
