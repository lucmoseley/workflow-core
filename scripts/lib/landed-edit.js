const fs = require("node:fs");
const path = require("node:path");
const { gitRead } = require("./dirty-tree.js");
const { matchBlobGroups } = require("./blob-batch-stream.js");
const { GIT_TIMEOUT_MS } = require("./git.js");
const { logError } = require("./arbiter-core");
const { matchLines } = require("./line-match.js");
const { readText } = require("./file-read.js");

/**
 * @param {string} tree
 * @param {string} rel
 * @param {string} rev
 * @returns {string | null}
 */
const readBlobAt = (tree, rel, rev) =>
	gitRead(["rev-parse", "--verify", "-q", `${rev}:${rel}`], tree)?.trim() ||
	null;

/**
 * @param {string} tree
 * @param {string} rel
 * @param {string} ref
 * @returns {{blob: string, commit: string}[]}
 */
function readLandedVersions(tree, rel, ref) {
	const atRef = readBlobAt(tree, rel, ref);
	const tip = gitRead(["rev-parse", "--verify", "-q", ref], tree)?.trim();
	const base = gitRead(["merge-base", "HEAD", ref], tree)?.trim();
	const raw = base
		? gitRead(
				[
					"log",
					"--format=%H",
					"--raw",
					"--no-abbrev",
					`${base}..${ref}`,
					"--",
					literal(rel),
				],
				tree,
			)
		: null;
	/** @type {{blob: string, commit: string}[]} */
	const versions = [];
	let commit = "";
	for (const line of (raw ?? "").split("\n")) {
		if (!line.startsWith(":")) {
			if (line) commit = line;
			continue;
		}
		const blob = line.split(" ")[3];
		if (blob && !versions.some((v) => v.blob === blob))
			versions.push({ blob, commit });
	}
	if (atRef && tip && !versions.some((v) => v.blob === atRef))
		versions.push({ blob: atRef, commit: tip });
	return versions;
}

/**
 * @param {string} tree
 * @param {string} rel
 * @param {string} blob
 * @param {string} ref
 * @returns {string | null}
 */
const findLandedCommit = (tree, rel, blob, ref) =>
	readLandedVersions(tree, rel, ref).find((v) => v.blob === blob)?.commit ??
	null;

/** @typedef {{ path: string, blob: string, commit: string, held: "blob" | "appended" }} LandedCopy */
/** @typedef {LandedCopy["held"] | "lines" | null} Landed */
/** @typedef {{ state: "blob", blob: string } | { state: "absent" } | { state: "unreadable" }} IndexEntry */

/** @param {string} rel */
const literal = (rel) => `:(literal)${rel}`;

/**
 * @param {string} tree
 * @param {string} rel
 * @returns {IndexEntry}
 */
function readIndexEntry(tree, rel) {
	const out = gitRead(["ls-files", "-s", "-z", "--", literal(rel)], tree);
	if (out === null) return { state: "unreadable" };
	const [only, ...rest] = out.split("\0").filter(Boolean);
	if (only === undefined) return { state: "absent" };
	const [, blob, stage] = only.split("\t", 1)[0]?.split(" ") ?? [];
	return rest.length === 0 && stage === "0" && blob
		? { state: "blob", blob }
		: { state: "unreadable" };
}

/**
 * @param {string} tree
 * @param {string} rel
 * @param {(string | null)[]} blobs
 */
function isIndexAt(tree, rel, blobs) {
	const index = readIndexEntry(tree, rel);
	if (index.state === "unreadable") return false;
	return blobs.includes(index.state === "blob" ? index.blob : null);
}

/**
 * @param {string} tree
 * @param {string} rel
 * @param {string} ref
 * @returns {(LandedCopy & { inHead: boolean }) | null}
 */
function readLevelClear(tree, rel, ref) {
	const st = fs.lstatSync(path.join(tree, rel), { throwIfNoEntry: false });
	if (!st?.isFile()) return null;
	if (gitRead(["merge-base", "--is-ancestor", "HEAD", ref], tree) === null)
		return null;
	const head = readBlobAt(tree, rel, "HEAD");
	if (head === readBlobAt(tree, rel, ref)) return null;
	const blob = gitRead(["hash-object", "--", rel], tree)?.trim();
	if (!blob) return null;
	if (!isIndexAt(tree, rel, [head, blob])) return null;
	const inHead = head !== null;
	const commit = findLandedCommit(tree, rel, blob, ref);
	if (commit !== null) return { path: rel, blob, commit, held: "blob", inHead };
	const tip = gitRead(["rev-parse", "--verify", "-q", ref], tree)?.trim();
	return tip && isAppendHeld(tree, rel, tip, inHead)
		? { path: rel, blob, commit: tip, held: "appended", inHead }
		: null;
}

/**
 * @param {string} text
 * @returns {string[]}
 */
function splitLines(text) {
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

/**
 * @param {string[]} lines
 * @returns {Map<string, number>}
 */
function countLines(lines) {
	/** @type {Map<string, number>} */
	const n = new Map();
	for (const line of lines) n.set(line, (n.get(line) ?? 0) + 1);
	return n;
}

/**
 * @param {string} tree
 * @param {string} rel
 * @param {string} ref
 * @param {boolean} inHead
 * @returns {boolean}
 */
function isAppendHeld(tree, rel, ref, inHead) {
	const there = gitRead(["show", `${ref}:${rel}`], tree);
	const before = inHead ? gitRead(["show", `HEAD:${rel}`], tree) : "";
	if (there === null || before === null) return false;
	if (before !== "" && !before.endsWith("\n")) return false;
	const read = readText(path.join(tree, rel));
	if (read.state !== "read") return false;
	const work = read.data;
	if (work.length <= before.length || !work.startsWith(before)) return false;
	const want = countLines(splitLines(work));
	const held = countLines(splitLines(there));
	return splitLines(work.slice(before.length)).every(
		(line) => (want.get(line) ?? 0) <= (held.get(line) ?? 0),
	);
}

/** @typedef {{from: number, to: number, lines: string[]}} Hunk */

/**
 * @param {string[]} head
 * @param {string[]} now
 * @returns {Hunk[]}
 */
function buildHunks(head, now) {
	const at = matchLines(head, now);
	/** @type {Hunk[]} */
	const hunks = [];
	let i = 0;
	let j = 0;
	while (i < head.length || j < now.length) {
		if (i < head.length && at[i] === j) {
			i++;
			j++;
			continue;
		}
		const from = i;
		while (i < head.length && at[i] === -1) i++;
		const next = at[i] ?? now.length;
		hunks.push({ from, to: i, lines: now.slice(j, next) });
		j = next;
	}
	return hunks;
}

/**
 * @param {string[]} head
 * @param {Hunk[]} hunks
 * @param {string[]} there
 */
function isChangeMade(head, hunks, there) {
	const at = matchLines(head, there);
	return hunks.length > 0 && hunks.every((h) => isHunkMade(at, h, there));
}

/**
 * @param {Int32Array} at
 * @param {Hunk} hunk
 * @param {string[]} there
 */
function isHunkMade(at, { from, to, lines }, there) {
	if (at.subarray(from, to).some((j) => j !== -1)) return false;
	const before = placeOf(at, from - 1, there.length);
	const after = placeOf(at, to, there.length);
	if (before === null || after === null) return false;
	const lo = before + 1;
	if (lines.length === 0) return after === lo;
	const standsAt = (/** @type {number} */ s) =>
		s >= lo &&
		s + lines.length <= after &&
		lines.every((line, k) => there[s + k] === line);
	return standsAt(lo) || standsAt(after - lines.length);
}

/**
 * @param {Int32Array} at
 * @param {number} i
 * @param {number} end
 */
function placeOf(at, i, end) {
	if (i < 0) return -1;
	const j = at[i];
	if (j === undefined) return end;
	return j === -1 ? null : j;
}

/**
 * @param {string} tree
 * @param {string} rel
 */
function readChange(tree, rel) {
	const read = readText(path.join(tree, rel));
	if (read.state !== "read") return null;
	const work = read.data;
	const head = (gitRead(["show", `HEAD:${rel}`], tree) ?? "").split("\n");
	return { head, hunks: buildHunks(head, work.split("\n")) };
}

/**
 * @param {string} tree
 * @param {{rel: string, blob: string}[]} files
 * @param {string} ref
 * @returns {Promise<Landed[]>}
 */
async function readLanded(tree, files, ref) {
	/** @type {Landed[]} */
	const out = files.map(() => null);
	/** @type {{blobs: string[], test: (body: Buffer) => boolean}[]} */
	const groups = [];
	/** @type {number[]} */
	const fileAt = [];
	files.forEach(({ rel, blob }, i) => {
		const blobs = readLandedVersions(tree, rel, ref).map((v) => v.blob);
		if (blobs.includes(blob)) {
			out[i] = "blob";
			return;
		}
		const head = readBlobAt(tree, rel, "HEAD");
		if (
			head !== null &&
			isIndexAt(tree, rel, [head, blob]) &&
			isAppendHeld(tree, rel, ref, true)
		) {
			out[i] = "appended";
			return;
		}
		const change = readChange(tree, rel);
		if (change === null) return;
		groups.push({
			blobs,
			test: (body) =>
				isChangeMade(
					change.head,
					change.hunks,
					body.toString("utf8").split("\n"),
				),
		});
		fileAt.push(i);
	});
	const found = await matchBlobGroups(groups, {
		cwd: tree,
		timeout: GIT_TIMEOUT_MS,
	}).catch((/** @type {unknown} */ e) => {
		logError("landed-edit", e);
		return groups.map(() => false);
	});
	found.forEach((hit, g) => {
		if (hit) out[/** @type {number} */ (fileAt[g])] = "lines";
	});
	return out;
}

/**
 * @param {string} tree
 * @param {string} ref
 */
function countUnlandedCommits(tree, ref) {
	const n = gitRead(["rev-list", "--count", "HEAD", "--not", ref], tree);
	return n === null ? null : Number(n.trim());
}

module.exports = { readLanded, countUnlandedCommits, literal, readLevelClear };
