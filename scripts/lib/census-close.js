const { SHORT_SHA } = require("./git.js");
const { CeilingPassed, NO_CEILING } = require("./git-ceiling.js");
const { asObject } = require("./json-shape.mts");
const { hasLine } = require("./marker-line.js");
const { buildBareCitationGrep } = require("./cited-issues.js");
const { AnchorsFault, SURFACE_ANCHORS } = require("./surface-anchors-file.mts");
const { scriptPath } = require("./script-path.js");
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
 * @typedef {{ digest: string, anchoredAt?: string, verdictKey: string, payloads: unknown }} AnchorRow
 * @typedef {{ sha: string, payloads: string[] }} MovedAt
 * @typedef {{ kind: "moved", sha: string, payloads: string[] } | { kind: "unchecked", sha: string }} QuietAt
 * @typedef {{ rel: string, kind: "unanchored" } | ({ rel: string } & QuietAt)} ExpiredRow
 * @typedef {{ rows: ExpiredRow[], reads: ReadsDrift | null }} CensusExpiry
 * @typedef {import("./census-row.mts").RowMove} RowMove
 * @typedef {Exclude<RowMove, { move: "moved" } | { move: "still" }>} QuietMove
 * @typedef {{ move: "fault", fault: unknown }} FaultMove
 * @typedef {{ rel: string } & (QuietMove | FaultMove)} QuietRow
 * @typedef {{ sha: string, before: Snapshot, quiet: QuietRow[] }} QuietCommit
 */

/** @returns {CensusExpiry} */
const nothingExpired = () => ({ rows: [], reads: null });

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
	if (commits.length === 0) return { rows: [], reads: drift };
	const reached = [...new Set(commits.flatMap((c) => c.touched))];
	prefetchReach([
		...commits.flatMap(({ touched, before, after }) => [
			/** @type {[Snapshot, string[]]} */ ([before, touched]),
			/** @type {[Snapshot, string[]]} */ ([after, touched]),
		]),
		[headSnap(), reached],
	]);
	const { changed, quiet } = splitByDigest(commits, guards);
	const digestMoved = rels.filter(
		(rel) =>
			changed.has(rel) && digestAt(headSnap(), rel) !== guards[rel]?.digest,
	);
	const unanchored = stillUnanchored(
		root,
		{ head: headSnap(), guards },
		digestMoved,
		ceiling,
	);
	const moved = readRowsMovedOrNone(root, guards, quiet, {
		skip: new Set(digestMoved),
		refusing: unanchored.size > 0,
		ceiling,
	});
	return {
		rows: rels.flatMap(
			/** @returns {ExpiredRow[]} */ (rel) => {
				if (unanchored.has(rel)) return [{ rel, kind: "unanchored" }];
				const at = moved.get(rel);
				return at === undefined ? [] : [{ rel, ...at }];
			},
		),
		reads: drift,
	};
}

/**
 * #7775
 * @param {string} root
 * @param {{ head: Snapshot, guards: Record<string, AnchorRow> }} at
 * @param {string[]} rels
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {Set<string>}
 */
function stillUnanchored(root, { head, guards }, rels, ceiling) {
	if (rels.length === 0 || head.commit === null) return new Set(rels);
	try {
		const { verdicts, passed } = rowLib().replayVerdicts(
			root,
			{ sha: head.commit, rev: "HEAD" },
			Object.fromEntries(rels.map((rel) => [rel, guards[rel] ?? {}])),
			{ ceiling },
		);
		if (passed) return new Set(rels);
		return new Set(rels.filter((rel) => verdicts[rel]?.why !== "unchanged"));
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault || e instanceof CeilingPassed))
			throw e;
		return new Set(rels);
	}
}

/**
 * @typedef {{ sha: string, touched: string[], unhashed: Set<string>, before: Snapshot, after: Snapshot }} ReachingCommit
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
			const readers = files.flatMap(reach.readersOf);
			reachBuilt ||= reach.built();
			if (readers.length === 0) return [];
			return [
				{
					sha,
					touched: [...new Set(readers.map(({ rel }) => rel))],
					unhashed: new Set(
						readers.filter((r) => r.unhashed).map(({ rel }) => rel),
					),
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
 * @returns {{ changed: Set<string>, quiet: QuietCommit[] }}
 */
function splitByDigest(commits, guards) {
	/** @type {Set<string>} */
	const changed = new Set();
	/** @type {QuietCommit[]} */
	const quiet = [];
	for (const commit of commits) {
		/** @type {QuietRow[]} */
		const rows = [];
		for (const rel of commit.touched) {
			const row = classifyAtCommit(commit, rel, guards[rel]?.payloads);
			if (row.move === "moved") changed.add(rel);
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
 * @param {{ skip: Set<string>, refusing: boolean, ceiling: import("./git-ceiling.js").GitCeiling }} opts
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
 * @param {{ skip: Set<string>, ceiling: import("./git-ceiling.js").GitCeiling }} opts
 * @returns {Map<string, QuietAt>}
 */
function readRowsMoved(root, guards, commits, { skip, ceiling }) {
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
		for (const row of open) {
			if (row.move === "fault") throw row.fault;
			if (row.move === "replay")
				rows[row.rel] = {
					anchoredAt: `${sha}^`,
					payloads: guards[row.rel]?.payloads,
				};
			else moved.set(row.rel, { kind: "unchecked", sha });
		}
		if (Object.keys(rows).length === 0) continue;
		const { verdicts, passed } = rowLib().replayVerdicts(
			root,
			{ sha, rev: sha.slice(0, SHORT_SHA) },
			rows,
			{ ceiling },
		);
		if (passed) throw passed;
		for (const [rel, verdict] of Object.entries(verdicts)) {
			const at = quietAtOf(sha, verdict);
			if (at) moved.set(rel, at);
		}
	}
	return moved;
}

/**
 * @param {string} sha
 * @param {import("./census-row.mts").Verdict} verdict
 * @returns {QuietAt | null}
 */
function quietAtOf(sha, verdict) {
	if (verdict.why === "output-moved")
		return { kind: "moved", sha, payloads: verdict.payloads };
	return verdict.why === "unchanged" ? null : { kind: "unchecked", sha };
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

/** @param {string} text */
const hasCensusLine = (text) => hasLine(text, "Census", "\\S");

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
		out[rel] = {
			digest,
			...(typeof anchoredAt === "string" && { anchoredAt }),
			verdictKey: JSON.stringify([row?.verdict, row?.selfSufficient]),
			payloads: row?.payloads,
		};
	}
	return out;
}

const CENSUS_SCRIPT = "check-instruction-surface.js";

/**
 * @param {number} n
 * @param {string[]} unanchored
 */
function buildUnanchoredPart(n, unanchored) {
	const censusScript = scriptPath(CENSUS_SCRIPT);
	const one = unanchored.length === 1;
	return `#${n}'s commits changed what ${unanchored.length} guard${one ? "" : "s"} the instruction-surface census measured print${one ? "s" : ""}, and ${one ? "its row is" : "their rows are"} not re-anchored:\n${unanchored.map((r) => `  ${r}`).join("\n")}\nRe-measure each (node ${censusScript} --touched-by <its commit> says how), then  node ${censusScript} --rebaseline --only ${unanchored.join(",")}  and commit ${SURFACE_ANCHORS}.`;
}

/**
 * @param {number} n
 * @param {({ rel: string } & MovedAt)[]} moved
 */
function buildMovedPart(n, moved) {
	const one = moved.length === 1;
	return `#${n}'s commits changed what ${moved.length} census row${one ? "'s" : "s'"} payloads print through a file the digest leaves out, and ${one ? "its verdict was" : "their verdicts were"} not rewritten since:\n${moved.map(({ rel, sha, payloads }) => `  ${rel}: ${payloads.join(", ")} at ${sha.slice(0, SHORT_SHA)}`).join("\n")}\nCheck each new output is the one meant (node ${scriptPath(CENSUS_SCRIPT)} --touched-by <its commit> prints it), then rewrite the row's verdict in ${SURFACE_ANCHORS} from it and commit ${SURFACE_ANCHORS}. Its digest did not move, so no re-anchor is owed.`;
}

/**
 * @param {number} n
 * @param {{ rel: string, sha: string }[]} unchecked
 */
function buildUncheckedPart(n, unchecked) {
	const one = unchecked.length === 1;
	return `#${n}'s commits reached ${unchecked.length} census row${one ? "" : "s"} only through a file the digest leaves out, and ${one ? "it carries" : "they carry"} no payloads to replay, so whether ${one ? "its" : "their"} output moved went unchecked:\n${unchecked.map(({ rel, sha }) => `  ${rel} at ${sha.slice(0, SHORT_SHA)}`).join("\n")}\nGive each row payloads in ${SURFACE_ANCHORS} (node ${scriptPath(CENSUS_SCRIPT)} --touched-by <its commit> then replays them) and commit ${SURFACE_ANCHORS}.`;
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
	const unanchored = rows.flatMap((r) =>
		r.kind === "unanchored" ? [r.rel] : [],
	);
	const moved = rows.flatMap((r) => (r.kind === "moved" ? [r] : []));
	const unchecked = rows.flatMap((r) => (r.kind === "unchecked" ? [r] : []));
	const parts = [
		...(unanchored.length > 0 ? [buildUnanchoredPart(n, unanchored)] : []),
		...(moved.length > 0 ? [buildMovedPart(n, moved)] : []),
		...(unchecked.length > 0 ? [buildUncheckedPart(n, unchecked)] : []),
		...(reads === null ? [] : [buildReadsPart(reads)]),
	];
	if (parts.length === 0) return "";
	const left = rows.length + (reads === null ? 0 : 1);
	return `${parts.join("\n")} ${buildCensusEscape(left === 1 ? "it" : "them")}`;
}

/**
 * @param {unknown} e
 * @returns {e is Error}
 */
const isContentFault = (e) =>
	e instanceof replayLib().PayloadFault && !e.unfinished;

/** @param {string} what */
const buildCensusEscape = (what) =>
	`Or, leaving ${what} for another ticket, add "**Census:** <why left, and which ticket owns it>" to the comment.`;

/**
 * #7998
 * @param {string} root
 * @param {number} n
 * @param {Pick<CensusReadOpts, "ceiling"> & { since: string }} opts
 * @returns {string}
 */
function readCensusRefusal(root, n, opts) {
	try {
		return censusRefusal(n, readCensusExpiry(root, n, opts));
	} catch (e) {
		if (!(e instanceof AnchorsFault || isContentFault(e))) throw e;
		return `#${n}'s census check cannot run, so whether its commits expired a census row is unknown: ${e.message}\nFix it and commit the fix. ${buildCensusEscape("the fault")}`;
	}
}

module.exports = {
	censusRefusal,
	hasCensusLine,
	readCensusExpiry,
	readCensusRefusal,
};
