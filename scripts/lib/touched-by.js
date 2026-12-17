const {
	GIT_MAX_BUFFER,
	prefetchAcross,
	readAt,
	readManifestAt,
	readSnapshot,
} = require("./census-digest.js");
const { buildGitCeiling } = require("./git-ceiling.js");
const { MANIFEST_REL, readManifest } = require("./guard-cores.js");
const { ReadFault } = require("./guard-digest.js");
const { envNumber } = require("./env-number.mts");

// workflow-core#2210 measured 0.5s for the census over a commit adding two rule files; ~60x that
const TOUCHED_BY_CEILING_MS = 30_000;
// workflow-core#7795 measured 42s un-niced over 9f7a6a1e5 at load 9-14; ~3x that
const AFTER_COMMIT_CEILING_MS = 120_000;
const CEILING_ENV = "WFC_TOUCHED_BY_CEILING_MS";

const SHADOW_LOG_FLAG = "--shadow-log";

/** @returns {import("./git-ceiling.js").GitCeiling} */
function touchedByCeiling() {
	return buildGitCeiling({
		label: "--touched-by",
		ms: envNumber(CEILING_ENV, TOUCHED_BY_CEILING_MS),
	});
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {Map<string, string>}
 */
function readTouchedBy(root, rev, ceiling) {
	const fields = String(
		ceiling.git(
			[
				"-C",
				root,
				"diff-tree",
				"--no-commit-id",
				"--name-status",
				"-r",
				"-z",
				"--root",
				"--diff-merges=first-parent",
				rev,
			],
			{
				encoding: "utf8",
				maxBuffer: GIT_MAX_BUFFER,
				stdio: ["ignore", "pipe", "pipe"],
			},
			`git diff-tree ${rev}`,
		),
	).split("\0");
	/** @type {Map<string, string>} */
	const touched = new Map();
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const [status, rel] = [fields[i], fields[i + 1]];
		if (status !== undefined && rel !== undefined) touched.set(rel, status);
	}
	return touched;
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 */
function readCommittedPair(root, rev, ceiling) {
	const at = readSnapshot(root, rev, { disk: false, ceiling });
	const parent = readSnapshot(root, `${rev}^`, { disk: false, ceiling });
	if (parent.tree === null && hasParent(root, rev, ceiling))
		throw new Error(
			`${rev}^ will not read, though ${rev} has a parent (a shallow clone?): fetch it with  git fetch --deepen=1  and run again`,
		);
	return {
		at: buildCommittedView(at, rev),
		parent: buildCommittedView(parent, `${rev}^`),
		warm: (/** @type {string[]} */ rels) =>
			prefetchAcross([
				[at, rels],
				[parent, rels],
			]),
	};
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 */
function hasParent(root, rev, ceiling) {
	const commit = String(
		ceiling.git(
			["-C", root, "cat-file", "commit", rev],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
			`git cat-file commit ${rev}`,
		),
	);
	return /^parent /m.test(commit.slice(0, commit.indexOf("\n\n")));
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {{ rev: string, view: import("./guard-digest.js").TreeView }[]}
 */
function readMergedIn(root, rev, ceiling) {
	const commit = String(
		ceiling.git(
			["-C", root, "cat-file", "commit", rev],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
			`git cat-file commit ${rev}`,
		),
	);
	const parents =
		commit.slice(0, commit.indexOf("\n\n")).match(/^parent /gm)?.length ?? 0;
	return Array.from({ length: Math.max(0, parents - 1) }, (_, i) => {
		const at = `${rev}^${i + 2}`;
		const snap = readSnapshot(root, at, { disk: false, ceiling });
		return { rev: at, view: buildCommittedView(snap, at) };
	});
}

/**
 * @param {import("./census-digest.js").Snapshot} snap
 * @param {string} rev
 * @returns {import("./guard-digest.js").TreeView}
 */
function buildCommittedView(snap, rev) {
	/** @type {<T>(what: string, read: () => T) => T} */
	const faulting = (what, read) => {
		try {
			return read();
		} catch (e) {
			throw new ReadFault(`cannot read ${what} at ${rev}`, { cause: e });
		}
	};
	return {
		key: `${snap.root}\0${snap.commit}`,
		has: (rel) => snap.tree?.has(rel) ?? false,
		read: (rel) => faulting(rel, () => readAt(snap, rel)),
		manifest: () =>
			faulting(MANIFEST_REL, () => readManifestAt(snap)) ?? readManifest(),
	};
}

module.exports = {
	AFTER_COMMIT_CEILING_MS,
	CEILING_ENV,
	SHADOW_LOG_FLAG,
	TOUCHED_BY_CEILING_MS,
	readCommittedPair,
	readMergedIn,
	readTouchedBy,
	touchedByCeiling,
};
