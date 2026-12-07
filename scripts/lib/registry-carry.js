const fs = require("node:fs");
const path = require("node:path");

const { GIT_TIMEOUT_MS, spawnGitSync } = require("./git.js");
const { parseIndexEntries } = require("./git-objects.js");
const { caught } = require("./caught.js");
const { readStagedAsMerged } = require("./clean-merge.mts");
const { githeadShas, readMergeHeadLines } = require("./merge-heads.js");
const {
	ANCHORS,
	buildAnchorsText,
	parseRows,
} = require("./registry-anchors-file.js");

const CARRIED_KINDS = new Set(["UNANCHORED", "STALE-PROSE"]);

/**
 * @typedef {{ theirs: string[], lands: boolean }} Merge
 * @typedef {{ guard: string, digest: string, merged: string[] }} Carried
 * @typedef {{ guard: string, why: string }} Kept
 * @typedef {{ carried: Carried[], dropped: string[], kept: Kept[], none: string | null, notDropped: string | null }} Judged
 * @typedef {{ kind: string, guard: string, digest?: string, hashes?: string[] }} Row
 * @typedef {Row & { digest: string, hashes: string[] }} Candidate
 */

/** @param {Row} w @returns {w is Candidate} */
const isCandidate = (w) =>
	CARRIED_KINDS.has(w.kind) && Boolean(w.digest) && Array.isArray(w.hashes);

/**
 * @param {string} root
 * @param {string[]} args
 * @param {string | Buffer} [input]
 * @returns {{ out: string, error: string | null }}
 */
function git(root, args, input) {
	const r = spawnGitSync(["-C", root, ...args], {
		encoding: "utf8",
		timeout: GIT_TIMEOUT_MS,
		input,
		stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
	});
	if (r.error) return { out: "", error: r.error.message };
	if (r.status !== 0)
		return {
			out: "",
			error: String(r.stderr).trim() || `git ${args[0]} exited ${r.status}`,
		};
	return { out: String(r.stdout), error: null };
}

/**
 * @param {string} root
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Merge | null}
 */
function readMerge(root, env = process.env) {
	const lines = readMergeHeadLines(root);
	if (lines.length > 0)
		return { theirs: lines, lands: env.WFC_INDEX_FROZEN !== "1" };
	const theirs = githeadShas(env);
	return theirs.length > 0 ? { theirs, lands: false } : null;
}

// #7274
/**
 * @param {string} root
 * @param {string[]} bases
 * @returns {{ rev: string, error: null } | { rev: null, error: string }}
 */
function virtualBase(root, bases) {
	const [first, ...rest] = [...bases].reverse();
	if (first === undefined)
		return { rev: null, error: "the merge has 0 merge bases" };
	let prev = first;
	let tree = first;
	for (const [i, next] of rest.entries()) {
		const r = spawnGitSync(
			["-C", root, "merge-tree", "--write-tree", "--no-messages", prev, next],
			{
				encoding: "utf8",
				timeout: GIT_TIMEOUT_MS,
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		[tree = ""] = String(r.stdout ?? "").split("\n");
		if (r.error || (r.status !== 0 && r.status !== 1) || !tree)
			return {
				rev: null,
				error: `git merge-tree of the merge bases failed (${r.error?.message ?? (String(r.stderr).trim() || `exit ${r.status}`)})`,
			};
		if (i === rest.length - 1) break;
		const made = git(root, [
			"-c",
			"user.name=virtual merge base",
			"-c",
			"user.email=virtual@merge.base",
			"commit-tree",
			tree,
			"-p",
			prev,
			"-p",
			next,
			"-m",
			"merged tree",
		]);
		if (made.error)
			return { rev: null, error: `git commit-tree failed (${made.error})` };
		prev = made.out.trim();
	}
	return { rev: tree, error: null };
}

/**
 * @param {string} root
 * @param {[string, string]} sides
 * @param {string[]} inputs
 */
function changedSince(root, sides, inputs) {
	const r = git(root, [
		"--literal-pathspecs",
		"diff",
		"--no-renames",
		"--name-only",
		"-z",
		...sides,
		"--",
		...inputs,
	]);
	return {
		paths: new Set(r.out.split("\0").filter(Boolean)),
		error: r.error,
	};
}

/**
 * @param {string} root
 * @param {string} theirs
 * @param {string[]} suspects
 * @returns {Set<string>}
 */
function readAsGitMerged(root, theirs, suspects) {
	if (suspects.length === 0) return new Set();
	const listed = git(root, [
		"--literal-pathspecs",
		"ls-files",
		"-s",
		"-z",
		"--",
		...suspects,
	]);
	/** @type {Map<string, string>} */
	const index = new Map();
	try {
		for (const e of parseIndexEntries(listed.out))
			index.set(e.path, e.stage === "0" ? e.oid : "unmerged");
	} catch {
		return new Set();
	}
	return readStagedAsMerged(root, theirs, index, suspects);
}

/**
 * @param {string} root
 * @param {{ base: string, theirs: string }} revs
 * @param {Candidate[]} rows
 * @param {Kept[]} kept
 * @returns {(Candidate & { merged: string[] })[] | string}
 */
function dropBothChanged(root, { base, theirs }, rows, kept) {
	const inputs = [...new Set(rows.flatMap((w) => w.hashes))];
	const ours = changedSince(root, [base, "HEAD"], inputs);
	const them = changedSince(root, [base, theirs], inputs);
	const notOurs = changedSince(root, ["--cached", "HEAD"], inputs);
	const notTheirs = changedSince(root, ["--cached", theirs], inputs);
	const failed = ours.error ?? them.error ?? notOurs.error ?? notTheirs.error;
	if (failed) return `git diff failed (${failed})`;
	const bothChanged = (/** @type {string} */ p) =>
		ours.paths.has(p) && them.paths.has(p);
	const mergeOwn = (/** @type {string} */ p) =>
		notOurs.paths.has(p) && notTheirs.paths.has(p);
	const asMerged = readAsGitMerged(
		root,
		theirs,
		inputs.filter((p) => bothChanged(p) || mergeOwn(p)),
	);
	return rows.flatMap((w) => {
		const refused = w.hashes.filter((p) => !asMerged.has(p));
		const both = refused.filter(bothChanged);
		const own = refused.filter(mergeOwn);
		if (both.length === 0 && own.length === 0)
			return [{ ...w, merged: w.hashes.filter(bothChanged) }];
		kept.push({
			guard: w.guard,
			why:
				both.length > 0
					? `both sides changed ${both.join(", ")}`
					: `the merge itself changed ${own.join(", ")}`,
		});
		return [];
	});
}

// #6684
/**
 * @param {string} root
 * @param {{ base: string, theirs: string }} revs
 * @param {Row[]} stale
 * @returns {{ dropped: string[], notDropped: string | null }}
 */
function judgeDropped(root, { base, theirs }, stale) {
	const orphans = stale.filter((w) => w.kind === "ORPHAN-ANCHOR");
	if (orphans.length === 0) return { dropped: [], notDropped: null };
	/** @type {Record<string, string>[]} */
	const sides = [];
	for (const rev of [base, "HEAD", theirs]) {
		const r = git(root, ["show", `${rev}:${ANCHORS}`]);
		const rows = r.error ? null : parseRows(r.out);
		if (rows === null)
			return { dropped: [], notDropped: `${rev}'s anchors went unread` };
		sides.push(rows);
	}
	const [o = {}, a = {}, b = {}] = sides;
	const dropped = orphans
		.map((w) => w.guard)
		.filter((g) => g in o && g in a !== g in b);
	return { dropped, notDropped: null };
}

/**
 * @param {string} root
 * @param {Merge} merge
 * @param {Row[]} stale
 * @param {{ oursStale: Set<string> | null, readTheirsFresh: (rev: string) => Set<string> | null }} parents
 * @returns {Judged}
 */
function judgeCarry(root, merge, stale, { oursStale, readTheirsFresh }) {
	/** @type {Judged} */
	const settled = {
		carried: [],
		dropped: [],
		kept: [],
		none: null,
		notDropped: null,
	};
	const nothing = (/** @type {string} */ why) => ({
		...settled,
		carried: [],
		kept: [],
		none: why,
	});
	const [theirs] = merge.theirs;
	if (merge.theirs.length !== 1 || theirs === undefined)
		return nothing(
			`a merge of ${merge.theirs.length} heads carries none (#4514)`,
		);
	const bases = git(root, ["merge-base", "--all", "HEAD", theirs]);
	if (bases.error) return nothing(`git merge-base failed (${bases.error})`);
	const virtual = virtualBase(root, bases.out.split("\n").filter(Boolean));
	if (virtual.rev === null) return nothing(virtual.error);
	const base = virtual.rev;
	Object.assign(settled, judgeDropped(root, { base, theirs }, stale));
	if (oursStale === null) return nothing("HEAD's rows went unread");

	const rows = stale.filter(isCandidate).filter((w) => {
		if (!oursStale.has(w.guard)) return true;
		settled.kept.push({ guard: w.guard, why: "it is not fresh on HEAD" });
		return false;
	});
	if (rows.length === 0) return settled;

	const survivors = dropBothChanged(root, { base, theirs }, rows, settled.kept);
	if (typeof survivors === "string") return nothing(survivors);
	if (survivors.length === 0) return settled;

	const theirsFresh = readTheirsFresh(theirs);
	if (theirsFresh === null) return nothing(`${theirs}'s rows went unread`);
	for (const w of survivors)
		if (theirsFresh.has(w.guard))
			settled.carried.push({
				guard: w.guard,
				digest: w.digest,
				merged: w.merged,
			});
		else
			settled.kept.push({
				guard: w.guard,
				why: `it is not fresh on ${theirs}`,
			});
	return settled;
}

/**
 * @param {string} root
 * @param {{ carried: Carried[], dropped: string[] }} settled
 * @returns {string | null}
 */
function writeSettled(root, { carried, dropped }) {
	const rel = ANCHORS;
	const listed = git(root, [
		"--literal-pathspecs",
		"ls-files",
		"-s",
		"-z",
		"--",
		rel,
	]);
	if (listed.error) return `git ls-files failed (${listed.error})`;
	/** @type {import("./git-objects.js").IndexEntry[]} */
	let entries;
	try {
		entries = parseIndexEntries(listed.out);
	} catch (e) {
		return caught(e).message;
	}
	const [entry] = entries;
	if (entries.length !== 1 || entry?.stage !== "0")
		return `${rel} is not one merged entry in the index`;
	const { mode, oid: blob } = entry;
	const staged = git(root, ["cat-file", "blob", blob]);
	if (staged.error) return `git cat-file failed (${staged.error})`;
	const patch = (/** @type {string} */ text) => {
		const rows = parseRows(text);
		if (rows === null) return null;
		for (const c of carried) rows[c.guard] = c.digest;
		for (const g of dropped) delete rows[g];
		return buildAnchorsText(rows);
	};
	const next = patch(staged.out);
	if (next === null) return `the staged ${rel} does not parse`;
	const written = git(root, ["hash-object", "-w", "--stdin"], next);
	if (written.error) return `git hash-object failed (${written.error})`;
	const updated = git(root, [
		"update-index",
		"--cacheinfo",
		`${mode},${written.out.trim()},${rel}`,
	]);
	if (updated.error) return `git update-index failed (${updated.error})`;

	const abs = path.join(root, rel);
	const disk = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
	const onDisk = disk === null || disk === staged.out ? next : patch(disk);
	if (onDisk === null)
		return `the working ${rel} does not parse, so only the index carries the rows`;
	fs.writeFileSync(abs, onDisk);
	return null;
}

module.exports = { judgeCarry, readMerge, writeSettled };
