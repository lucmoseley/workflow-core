const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stripVTControlCharacters } = require("node:util");
const { caught, parseErrorText } = require("./caught.js");
const { requiredGroup } = require("./regex-group.mts");
const { commitSha } = require("./commit-sha.js");
const {
	isPushFaultText,
	PushRefused,
	readGitLines,
	REMOTE_TRIES,
	remoteBackoffMs,
} = require("./network-fault.js");
const { parseFirstLine } = require("./first-line.js");
const { REMOTE } = require("./landing-refs.js");
const { execGit, SHA_RE, SHORT_SHA, writeMergeTree } = require("./git.js");
const { writeFd } = require("./write-fd.js");
const {
	linkArtefacts,
	unlinkArtefacts,
	unlinkedArtefactFault,
} = require("./isolated-worktree.js");
const { buildLanderTreePrefix } = require("./lander-tree.mts");
const { GATED_COMMIT_TIMEOUT_MS } = require("./run-budgeted.js");

// guess, workflow-core#2402
const LANDER_GIT_TIMEOUT_MS = 120 * 1000;
// guess, workflow-core#2402
const PUSH_TIMEOUT_MS = 20 * 60 * 1000;

/** @param {string} text */
const parseRefusal = (text) => readGitLines(text)[0] ?? parseFirstLine(text);

// guess, workflow-core#4515
const REFUSAL_TAIL_LINES = 40;
// guess, workflow-core#4800
const VERDICT_LINE_MAX = 300;
// guess, workflow-core#4800
const REFUSAL_MAX = 50_000;
const REFUSAL_CUT = "[…]";

const ADDED_FAULTS = /^The fault\(s\) below are NOT in /;
const VERDICT_LINE =
	/^(?:not carried |no row carried across this merge: |FAIL: )/;

const CUT_MARK = "…";

/** @param {string} line */
const cutLine = (line) =>
	line.length > VERDICT_LINE_MAX
		? `${line.slice(0, VERDICT_LINE_MAX - 1)}${CUT_MARK}`
		: line;

/** @param {string} text */
function parseGateRefusal(text) {
	const whole = parseRefusalText(text, false);
	if (whole.length <= REFUSAL_MAX) return whole;
	const cut = parseRefusalText(text, true);
	return cut.length <= REFUSAL_MAX
		? cut
		: `${cut.slice(0, REFUSAL_MAX)}\n${REFUSAL_CUT}`;
}

/**
 * @param {string} text
 * @param {boolean} cutTail
 */
function parseRefusalText(text, cutTail) {
	const lines = stripVTControlCharacters(text)
		.split("\n")
		.map((l) => l.trimEnd())
		.filter((l) => l !== "");
	const tailFrom = lines.length - REFUSAL_TAIL_LINES;
	/** @type {string[]} */
	const kept = [];
	let inFaults = false;
	let next = 0;
	lines.forEach((line, i) => {
		inFaults = ADDED_FAULTS.test(line) || (inFaults && line.startsWith("  "));
		const inTail = i >= tailFrom;
		if (!inTail && !inFaults && !VERDICT_LINE.test(line)) return;
		if (i > next) kept.push(REFUSAL_CUT);
		kept.push(inTail && !cutTail ? line : cutLine(line));
		next = i + 1;
	});
	return kept.join("\n");
}

/** @param {unknown} err */
const readThrownText = (err) => {
	const e = caught(err);
	return String(e.stderr || e.message);
};

/**
 * @param {() => unknown} call
 * @returns {string|null}
 */
function stderrIfThrown(call) {
	try {
		call();
		return null;
	} catch (err) {
		return readThrownText(err);
	}
}
/** @param {string} sha */
const short = (sha) => sha.slice(0, SHORT_SHA);

/**
 * @template T
 * @param {{wait: (ms: number) => Promise<void>,
 *   retried?: (retry: number, err: unknown) => void}} deps
 * @param {() => T | Promise<T>} call
 * @param {(err: unknown) => boolean} isFault
 * @returns {Promise<T>}
 */
async function remote({ wait, retried }, call, isFault) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await call();
		} catch (err) {
			if (attempt >= REMOTE_TRIES || !isFault(err)) throw err;
			retried?.(attempt, err);
			await wait(remoteBackoffMs(attempt));
		}
	}
}

/** @param {number} ms */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {string} root
 * @param {string[]} shas
 * @returns {string[]}
 */
function readLocalCommits(root, shas) {
	if (shas.length === 0) return [];
	let printed;
	try {
		printed = readGitFed(
			root,
			["cat-file", "--batch-check=%(objectname)"],
			shas.map((sha) => `${sha}^{commit}\n`).join(""),
		);
	} catch {
		return [];
	}
	return printed.split("\n").filter((line) => shas.includes(line));
}

/**
 * @param {string} root
 * @param {string[]} args
 * @param {string} input
 */
const readGitFed = (root, args, input) =>
	execGit(args, {
		cwd: root,
		encoding: "utf8",
		stdio: ["pipe", "pipe", "pipe"],
		timeout: LANDER_GIT_TIMEOUT_MS,
		input,
	});

/**
 * @param {string} root
 * @param {string[]} args
 */
const readGit = (root, args) =>
	execGit(args, {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: LANDER_GIT_TIMEOUT_MS,
	});

/**
 * @param {string} root
 * @param {string} a
 * @param {string} b
 */
function isAncestor(root, a, b) {
	try {
		readGit(root, ["merge-base", "--is-ancestor", a, b]);
		return true;
	} catch (err) {
		if (caught(err).status === 1) return false;
		throw err;
	}
}

/**
 * @param {string} root
 * @param {string} sha
 * @param {string} of
 */
function isTwinnedOn(root, sha, of) {
	const marks = readGit(root, ["cherry", of, sha]).split("\n").filter(Boolean);
	return marks.length > 0 && marks.every((line) => line.startsWith("- "));
}

/**
 * @param {string} root
 * @param {string} sha
 * @param {string} of
 * @param {ReadonlySet<string>} derived
 */
function isAbsorbedOn(root, sha, of, derived) {
	const merged = writeMergeTree(root, of, sha, LANDER_GIT_TIMEOUT_MS);
	if (merged.error !== null) throw new Error(merged.error);
	if (!merged.conflicted.every((file) => derived.has(file))) return false;
	return readGit(root, ["diff-tree", "-r", "--name-only", of, merged.tree])
		.split("\n")
		.filter(Boolean)
		.every((file) => derived.has(file));
}

/**
 * workflow-core#7330
 * @param {string} root
 * @param {string} sha
 * @param {string} of
 * @param {ReadonlySet<string>} derived
 * @returns {string|null}
 */
function readCodeDiffId(root, sha, of, derived) {
	if (commitSha(root, sha) === null) return null;
	let base;
	try {
		base = readGit(root, ["merge-base", of, sha]).trim();
	} catch (err) {
		if (caught(err).status === 1) return null;
		throw err;
	}
	const patch = readGit(root, [
		"diff",
		"--no-renames",
		"--full-index",
		"--binary",
		base,
		sha,
		"--",
		".",
		...[...derived].map((file) => `:(exclude,top)${file}`),
	]);
	if (patch === "") return null;
	const id = readGitFed(root, ["patch-id", "--stable"], patch)
		.split(" ", 1)
		.join("");
	if (id === "") throw new Error(`git patch-id printed no id for ${sha}`);
	return id;
}

const RELANDS_TRAILER = "Relands";
const RELANDS_LINE = new RegExp(
	`^${RELANDS_TRAILER}:[ \\t]*\\x60?([0-9a-f]+)(?![0-9a-z])`,
	"gim",
);

/**
 * @param {string} text
 * @returns {string[]}
 */
const relandsNamesIn = (text) =>
	[...text.matchAll(RELANDS_LINE)]
		.map((m) => requiredGroup(m, 1, RELANDS_LINE).toLowerCase())
		.filter((v) => SHA_RE.test(v));

/**
 * @typedef {{readonly named: string, readonly by: string}} RelandsName
 * @typedef {{readonly on: RelandsName,
 *   readonly holds: ReadonlySet<string>}} Reland
 * @typedef {{readonly named: readonly RelandsName[],
 *   readonly relands: readonly Reland[]}} RelandsGraph
 */

/**
 * @param {string} root
 * @param {string[]} args
 * @returns {ReadonlyArray<{readonly sha: string,
 *   readonly names: readonly string[]}>}
 */
const readLogRelands = (root, args) =>
	readGit(root, ["log", "--format=%x00%H%n%B", ...args])
		.split("\0")
		.slice(1)
		.map((entry) => {
			const cut = entry.indexOf("\n");
			return {
				sha: entry.slice(0, cut),
				names: relandsNamesIn(entry.slice(cut + 1)),
			};
		});

/**
 * workflow-core#6909
 * @param {string} root
 * @param {string} of
 * @returns {RelandsGraph}
 */
function relandsGraph(root, of) {
	const named = readLogRelands(root, [
		"--regexp-ignore-case",
		`--grep=^${RELANDS_TRAILER}:`,
		of,
	]).flatMap(({ sha, names }) => names.map((n) => ({ named: n, by: sha })));
	/** @type {Set<string>} */
	const seen = new Set();
	/** @type {Reland[]} */
	const relands = [];
	let hops = named.map((on) => ({ v: on.named, on }));
	while (hops.length > 0) {
		/** @type {Array<{v: string, on: RelandsName}>} */
		const next = [];
		for (const { v, on } of hops) {
			const at = commitSha(root, v);
			if (at === null || seen.has(at)) continue;
			seen.add(at);
			/** @type {Set<string>} */
			const holds = new Set();
			for (const { sha, names } of readLogRelands(root, [`${of}..${at}`])) {
				holds.add(sha);
				for (const w of names) next.push({ v: w, on });
			}
			relands.push({ on, holds });
		}
		hops = next;
	}
	return { named, relands };
}

/**
 * workflow-core#6909
 * @param {string} root
 * @param {RelandsGraph} graph
 * @param {string} sha
 * @returns {(RelandsName & {readonly direct: boolean})|null}
 */
function relandedBy(root, { named, relands }, sha) {
	if (named.length === 0) return null;
	const tip = commitSha(root, sha);
	if (tip === null) return null;
	const direct = named.find((n) => tip.startsWith(n.named));
	if (direct !== undefined) return { ...direct, direct: true };
	const hop = relands.find((r) => r.holds.has(tip));
	return hop === undefined ? null : { ...hop.on, direct: false };
}

/**
 * @param {string} root
 * @param {string[]} patterns
 * @param {(heads: Map<string, string>) => string[]} fetch
 * @param {(shas: string[]) => boolean} [areLocal]
 * @returns {Map<string, string>}
 */
function readRemoteHeads(
	root,
	patterns,
	fetch,
	areLocal = (shas) =>
		readLocalCommits(root, shas).length === new Set(shas).size,
) {
	const heads = new Map(
		readGit(root, ["ls-remote", REMOTE, ...patterns])
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const [sha = "", ref = ""] = line.split("\t");
				return [ref, sha];
			}),
	);
	const refspecs = fetch(heads);
	if (refspecs.length > 0 && !areLocal([...heads.values()]))
		readGit(root, ["fetch", "--quiet", REMOTE, ...refspecs]);
	return heads;
}

/**
 * @template T
 * @param {string} root
 * @param {string} tip
 * @param {{program: string, use: import("./lander-tree.mts").LanderTreeUse}} names
 * @param {(dir: string, inTree: (args: string[], timeout?: number) => string) => T} use
 * @returns {T}
 */
function withThrowawayTree(root, tip, { program, use: purpose }, use) {
	const dir = fs.mkdtempSync(
		path.join(os.tmpdir(), buildLanderTreePrefix(purpose)),
	);
	try {
		readGit(root, ["worktree", "add", "--quiet", "--detach", dir, tip]);
	} catch (err) {
		const unremoved = stderrIfThrown(() =>
			readGit(root, ["worktree", "remove", "--force", "--force", dir]),
		);
		if (unremoved !== null && !/is not a working tree/.test(unremoved))
			writeFd(
				2,
				`${program}: could not remove the ${purpose}'s worktree ${dir}: ${parseRefusal(unremoved)}\n`,
			);
		fs.rmSync(dir, { recursive: true, force: true });
		throw err;
	}
	/** @param {string[]} args @param {number} [timeout] */
	const inTree = (args, timeout = LANDER_GIT_TIMEOUT_MS) =>
		execGit(args, {
			cwd: dir,
			encoding: "utf8",
			stdio: ["pipe", "pipe", "pipe"],
			timeout,
		});
	try {
		const linkFault =
			linkArtefacts(root, dir) ?? unlinkedArtefactFault(root, dir);
		if (linkFault !== null) throw new Error(linkFault);
		return use(dir, inTree);
	} finally {
		unlinkArtefacts(dir);
		const unremoved = stderrIfThrown(() =>
			readGit(root, ["worktree", "remove", "--force", dir]),
		);
		if (unremoved !== null)
			writeFd(
				2,
				`${program}: could not remove the ${purpose}'s worktree ${dir}: ${parseRefusal(unremoved)}\n`,
			);
	}
}

/**
 * @param {(args: string[]) => string} inTree
 * @returns {string[]}
 */
const readConflictedFiles = (inTree) =>
	inTree(["diff", "--name-only", "--diff-filter=U"])
		.split("\n")
		.filter(Boolean);

/**
 * @param {string} root
 * @param {string[]} args
 * @param {string} [to]
 */
function pushRemote(root, args, to = REMOTE) {
	try {
		execGit(["push", "--quiet", to, ...args], {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: PUSH_TIMEOUT_MS,
		});
	} catch (err) {
		const e = caught(err);
		if (e.status !== undefined && !isPushFaultText(e.stderr ?? ""))
			throw new PushRefused(e.message, { cause: err });
		if (e.code !== "ETIMEDOUT") throw err;
		throw new Error(
			`git push ${args.join(" ")} timed out after ${PUSH_TIMEOUT_MS / 60_000} min`,
			{ cause: err },
		);
	}
}

/** @typedef {"deleted" | "gone" | "moved"} RefDelete */

const STALE = /\(stale info\)/;

/**
 * @param {string} root
 * @param {string} branch
 * @param {string} sha
 * @param {string} [to]
 * @returns {RefDelete}
 */
function deleteRemoteRef(root, branch, sha, to = REMOTE) {
	const ref = `refs/heads/${branch}`;
	try {
		pushRemote(root, [`--force-with-lease=${ref}:${sha}`, `:${ref}`], to);
		return "deleted";
	} catch (err) {
		if (!STALE.test(parseErrorText(err))) throw err;
		return readGit(root, ["ls-remote", to, ref]) === "" ? "gone" : "moved";
	}
}

/**
 * @param {string} root
 * @param {string} branch
 * @param {string} sha
 */
function createRemoteRef(root, branch, sha) {
	const ref = `refs/heads/${branch}`;
	try {
		pushRemote(root, [`--force-with-lease=${ref}:`, `${sha}:${ref}`]);
	} catch (err) {
		if (!STALE.test(parseErrorText(err))) throw err;
		const held = readGit(root, ["ls-remote", REMOTE, ref]).split("\t")[0];
		if (held !== sha) throw err;
	}
}

module.exports = {
	createRemoteRef,
	deleteRemoteRef,
	GATED_COMMIT_TIMEOUT_MS,
	LANDER_GIT_TIMEOUT_MS,
	isAbsorbedOn,
	isAncestor,
	relandedBy,
	relandsGraph,
	RELANDS_TRAILER,
	isTwinnedOn,
	parseRefusal,
	pause,
	parseGateRefusal,
	PUSH_TIMEOUT_MS,
	pushRemote,
	readConflictedFiles,
	readCodeDiffId,
	readGit,
	readRemoteHeads,
	remote,
	short,
	CUT_MARK,
	withThrowawayTree,
};
