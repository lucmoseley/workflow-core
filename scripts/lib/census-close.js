const fs = require("node:fs");
const path = require("node:path");
const { SHORT_SHA } = require("./git.js");
const { noop } = require("./noop.js");
const { now: clockNow } = require("./clock.js");
const { byCodeUnit } = require("./by-code-unit.js");
const { hostRoot } = require("./host-root.js");
const { parseJsonl } = require("./jsonl.js");
const { readText } = require("./file-read.js");
const { fromEnv } = require("./session-id.js");
const { CeilingPassed, NO_CEILING } = require("./git-ceiling.js");
const { asObject } = require("./json-shape.mts");
const { caught } = require("./caught.js");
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
	prefetchReach,
	readAt,
	readReachReads,
	readSnapshot,
	reachReadsDrift,
	readersAt,
} = require("./census-digest.js");

const replayLib = () => require("./census-replay.mts");
const rowLib = () => require("./census-row.mts");

/**
 * @typedef {import("./census-digest.js").Snapshot} Snapshot
 * @typedef {import("./census-digest.js").CensusReadOpts} CensusReadOpts
 * @typedef {import("./census-digest.js").EntriesOf} EntriesOf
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
 * @typedef {import("./census-row.mts").RowMove} RowMove
 * @typedef {Exclude<RowMove, { move: "moved" } | { move: "still" }>} QuietMove
 * @typedef {{ move: "fault", fault: unknown }} FaultMove
 * @typedef {{ rel: string } & (QuietMove | FaultMove)} QuietRow
 * @typedef {{ sha: string, before: Snapshot, quiet: QuietRow[] }} QuietCommit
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
		"--format=%x00%H",
		"--name-only",
		...shas,
	]);
	/** @type {Snapshot | undefined} */
	let head;
	const headSnap = () => {
		head ??= readSnapshot(root, "HEAD", { ceiling });
		return head;
	};
	const entriesOf = entriesIn(guards);
	const { commits, reachBuilt } = readCommitsReaching(
		root,
		log,
		{ rels, entriesOf, reads },
		ceiling,
	);
	// #7726 #7820
	const live =
		reachBuilt || commits.length > 0
			? readReachReads(headSnap(), rels, entriesOf)
			: null;
	const drift = live === null ? null : reachReadsDrift(live, reads);
	if (commits.length === 0) return { rows: [], reads: drift, reworded: [] };
	const reached = [...new Set(commits.flatMap((c) => c.touched))];
	prefetchReach([
		...commits.flatMap(({ touched, before, after }) => [
			/** @type {[Snapshot, string[]]} */ ([before, touched]),
			/** @type {[Snapshot, string[]]} */ ([after, touched]),
		]),
		[headSnap(), reached],
	]);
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
 * @param {ReachingCommit[]} commits
 * @param {Set<string>} reworded
 * @returns {RewordedAt[]}
 */
function rewordedAt(commits, reworded) {
	return commits.flatMap(({ sha, touched, via }) => {
		const rows = touched.filter((rel) => reworded.has(rel));
		if (rows.length === 0) return [];
		const libraries = [
			...new Set(rows.flatMap((rel) => via.get(rel) ?? [])),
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
		const { verdicts, passed } = rowLib().replayVerdicts(
			root,
			{ sha: head.commit, rev: "HEAD" },
			Object.fromEntries(live.map((rel) => [rel, guards[rel] ?? {}])),
			{
				ceiling,
				refuseFault: true,
				ownMoved: (rel) => rowLib().ownMovedAt(head, rel, guards[rel] ?? {}),
			},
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
 * @param {{ head: Snapshot, guards: Record<string, AnchorRow>, changed: Map<string, ReachingCommit[]> }} at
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
 * #8297
 * @param {string} root
 * @param {Map<string, ReachingCommit[]>} changed
 * @param {Map<string, MovedClass | "reworded" | null>} unanchored
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {Set<string>}
 */
function readRowsLeftOwed(root, changed, unanchored, ceiling) {
	const left = new Set(
		[...unanchored].flatMap(([rel, at]) =>
			at !== null && at !== "reworded" ? [rel] : [],
		),
	);
	const movers = new Set([...left].flatMap((rel) => changed.get(rel) ?? []));
	for (const commit of movers) {
		const moved = [...left].filter((rel) => changed.get(rel)?.includes(commit));
		if (moved.length === 0) continue;
		const was = readAnchorRowsAt(commit.before) ?? {};
		const { rels } = rowLib().readLeftOwed(
			root,
			commit,
			Object.fromEntries(
				moved.flatMap((rel) => {
					const row = was[rel];
					return row ? [[rel, row]] : [];
				}),
			),
			ceiling,
		);
		for (const rel of moved) if (!rels.has(rel)) left.delete(rel);
	}
	return left;
}

/**
 * @typedef {{ sha: string, touched: string[], unhashed: Set<string>, via: Map<string, string[]>, before: Snapshot, after: Snapshot }} ReachingCommit
 */

/**
 * #7813
 * @param {string} root
 * @param {string} log
 * @param {{ rels: string[], entriesOf: EntriesOf, reads: Iterable<string> }} index
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {{ commits: ReachingCommit[], reachBuilt: boolean }}
 */
function readCommitsReaching(root, log, { rels, entriesOf, reads }, ceiling) {
	let reachBuilt = false;
	const commits = log
		.split("\0")
		.slice(1)
		.flatMap((entry) => {
			const [sha, ...files] = entry.split("\n").filter(Boolean);
			if (sha === undefined) return [];
			/** @type {Snapshot | undefined} */
			let before;
			/** @type {Snapshot | undefined} */
			let after;
			const beforeOf = () => {
				before ??= readSnapshot(root, `${sha}^`, { disk: false, ceiling });
				return before;
			};
			const afterOf = () => {
				after ??= readSnapshot(root, sha, { ceiling });
				return after;
			};
			const reach = readersAt(afterOf, rels, {
				entriesOf,
				reads,
				priorOf: beforeOf,
			});
			/** @type {Map<string, string[]>} */
			const via = new Map();
			const readers = files.flatMap((file) =>
				reach.readersOf(file).map((r) => {
					via.set(r.rel, [...(via.get(r.rel) ?? []), file]);
					return r;
				}),
			);
			reachBuilt ||= reach.built();
			if (readers.length === 0) return [];
			return [
				{
					sha,
					touched: [...new Set(readers.map(({ rel }) => rel))],
					unhashed: new Set(
						readers.filter((r) => r.unhashed).map(({ rel }) => rel),
					),
					via,
					before: beforeOf(),
					after: afterOf(),
				},
			];
		});
	return { commits, reachBuilt };
}

/**
 * @param {ReachingCommit[]} commits
 * @param {Record<string, AnchorRow>} guards
 * @returns {{ changed: Map<string, ReachingCommit[]>, quiet: QuietCommit[] }}
 */
function splitByDigest(commits, guards) {
	/** @type {Map<string, ReachingCommit[]>} */
	const changed = new Map();
	/** @type {QuietCommit[]} */
	const quiet = [];
	for (const commit of commits) {
		/** @type {QuietRow[]} */
		const rows = [];
		for (const rel of commit.touched) {
			const row = classifyAtCommit(commit, rel, guards[rel]?.payloads);
			if (row.move === "moved")
				changed.set(rel, [...(changed.get(rel) ?? []), commit]);
			else if (row.move !== "still") rows.push({ rel, ...row });
		}
		if (rows.length > 0)
			quiet.push({ sha: commit.sha, before: commit.before, quiet: rows });
	}
	return { changed, quiet };
}

/**
 * @param {ReachingCommit} commit
 * @param {string} rel
 * @param {unknown} payloads
 * @returns {RowMove | FaultMove}
 */
function classifyAtCommit({ unhashed, before, after }, rel, payloads) {
	const at = {
		was: digestAt(before, rel),
		now: digestAt(after, rel),
		unhashed: unhashed.has(rel),
	};
	try {
		return rowLib().classifyTouchedRow(rel, at, payloads);
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault)) throw e;
		return { move: "fault", fault: e };
	}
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
	for (const { sha, before, quiet } of commits) {
		const was = readAnchorRowsAt(before);
		/** @type {Record<string, import("./census-row.mts").AnchoredRow>} */
		const rows = {};
		const open = quiet.filter(
			({ rel }) =>
				!skip.has(rel) &&
				!moved.has(rel) &&
				// #7477 #7998
				(was === null || was[rel]?.verdictKey === guards[rel]?.verdictKey),
		);
		for (const rel of splitReplayed(sha, open, guards, rows))
			moved.set(rel, { kind: "unchecked", sha });
		if (Object.keys(rows).length === 0) continue;
		const { verdicts, passed } = rowLib().replayVerdicts(
			root,
			{ sha, rev: sha.slice(0, SHORT_SHA) },
			rows,
			{ ceiling, ownMoved: () => false },
		);
		if (passed) throw passed;
		for (const [rel, verdict] of Object.entries(verdicts)) {
			if (verdict.why === "reworded") reworded.add(rel);
			const at = quietAtOf(sha, verdict);
			if (at) moved.set(rel, at);
		}
	}
	return moved;
}

/**
 * @param {string} sha
 * @param {QuietRow[]} open
 * @param {Record<string, AnchorRow>} guards
 * @param {Record<string, import("./census-row.mts").AnchoredRow>} rows
 * @returns {string[]}
 */
function splitReplayed(sha, open, guards, rows) {
	/** @type {string[]} */
	const unchecked = [];
	for (const row of open) {
		if (row.move === "fault") throw row.fault;
		if (row.move === "replay")
			rows[row.rel] = {
				anchoredAt: `${sha}^`,
				payloads: guards[row.rel]?.payloads,
			};
		else unchecked.push(row.rel);
	}
	return unchecked;
}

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

const SHADOW_LOG = "census-reworded-shadow.jsonl";

/**
 * #8179 #8064
 * @param {string} root
 * @param {number} n
 * @param {RewordedAt[]} reworded
 */
function appendShadowRows(root, n, reworded) {
	if (reworded.length === 0) return;
	try {
		writeShadowRows(root, n, reworded);
	} catch (e) {
		writeFd(2, `census shadow row not written (${caught(e).message}).\n`);
	}
}

/**
 * @param {string} root
 * @param {number} n
 * @param {RewordedAt[]} reworded
 */
function writeShadowRows(root, n, reworded) {
	const { stateDirFor } = require("./arbiter-core.js");
	const host = hostRoot(root);
	const file = path.join(stateDirFor(host), SHADOW_LOG);
	const had = readText(file);
	const seen = new Set(
		had.state === "read"
			? parseJsonl(had.data).rows.flatMap((r) => {
					const row = asObject(r);
					return row && Array.isArray(row.rows)
						? row.rows.map((rel) => `${row.sha}\0${rel}`)
						: [];
				})
			: [],
	);
	const at = new Date(clockNow()).toISOString();
	const lines = reworded.flatMap(({ sha, rows, libraries }) => {
		const fresh = rows.filter((rel) => !seen.has(`${sha}\0${rel}`));
		if (fresh.length === 0) return [];
		return [
			JSON.stringify({
				sha,
				ticket: n,
				rows: fresh,
				libraries,
				repo: path.basename(host),
				session: fromEnv(),
				at,
			}),
		];
	});
	if (lines.length === 0) return;
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${lines.join("\n")}\n`);
}

/**
 * #7998
 * @param {string} root
 * @param {number} n
 * @param {Pick<CensusReadOpts, "ceiling"> & { since: string }} opts
 * @returns {{ refusal: string, onPass: () => void }}
 */
function readCensusRefusal(root, n, opts) {
	try {
		const expiry = readCensusExpiry(root, n, opts);
		const refusal = censusRefusal(n, expiry);
		return {
			refusal,
			onPass: () => {
				if (refusal === "") appendShadowRows(root, n, expiry.reworded);
			},
		};
	} catch (e) {
		if (!(e instanceof AnchorsFault || isContentFault(e))) throw e;
		return {
			refusal: `#${n}'s census check cannot run, so whether its commits expired a census row is unknown: ${e.message}\nFix it and commit the fix.`,
			onPass: noop,
		};
	}
}

module.exports = { readCensusRefusal };
