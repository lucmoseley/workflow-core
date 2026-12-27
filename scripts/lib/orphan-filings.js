const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { orFallback } = require("./caught.js");
const { asObject, stringMembers } = require("./json-shape.mts");
const { requiredGroup } = require("./regex-group.mts");
const { gitRead } = require("./dirty-tree.js");
const { scriptCommand } = require("./script-path.js");
const { foldHomeWord } = require("./home-path.js");

const FILED_DIR = "orphaned-edits-filed";

// guess, workflow-core#4439
const FILE_KEY_HEX = 32;
const WORKTREE_KEY_HEX = 16;
const TITLE_TAG_HEX = 10;

/** @param {string} s */
const hashOf = (s) => createHash("sha256").update(s).digest("hex");

const ISSUE_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/;
const ISSUE_NUMBER = /^#(\d+)\b/;

/**
 * @param {string} ref
 * @returns {import("./issue-ref.mts").IssueRef|null}
 */
function parseFilingRef(ref) {
	const url = ISSUE_URL.exec(ref);
	if (url)
		return {
			repo: requiredGroup(url, 1, ISSUE_URL),
			number: Number(requiredGroup(url, 2, ISSUE_URL)),
		};
	const bare = ISSUE_NUMBER.exec(ref);
	return bare
		? { repo: null, number: Number(requiredGroup(bare, 1, ISSUE_NUMBER)) }
		: null;
}

/** @param {string} ref */
function normalizeFilingRef(ref) {
	const parsed = parseFilingRef(ref);
	return parsed === null || parsed.repo !== null ? ref : `#${parsed.number}`;
}

/**
 * @param {string} file
 * @returns {{at: number, ref: string|null, dirt: string[], worktree: string|null}|null}
 */
function readMarker(file) {
	return orFallback(() => {
		const m = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		if (m === null) return null;
		return {
			at: Number(m.at),
			ref:
				typeof m.ref === "string" && m.ref !== ""
					? normalizeFilingRef(m.ref)
					: null,
			dirt: stringMembers(m.dirt),
			worktree: typeof m.worktree === "string" ? m.worktree : null,
		};
	}, null);
}

const WORKTREE_MARK = "wt-";

/** @param {string} label */
const worktreePrefix = (label) =>
	`${WORKTREE_MARK}${hashOf(label).slice(0, WORKTREE_KEY_HEX)}-`;

/** @param {{worktree: string|null, state: string}} unit */
function markerName({ worktree, state }) {
	if (worktree === null) return `${hashOf(state).slice(0, FILE_KEY_HEX)}.json`;
	return `${worktreePrefix(worktree)}${hashOf(state).slice(0, WORKTREE_KEY_HEX)}.json`;
}

/**
 * @param {{state: string}} unit
 */
const stateTag = ({ state }) => hashOf(state).slice(0, TITLE_TAG_HEX);

/**
 * @param {string} dir
 * @returns {string[]|null}
 */
function readWorktreeEdits(dir) {
	const out = gitRead(
		[
			"--no-optional-locks",
			"status",
			"--porcelain",
			"--untracked-files=all",
			"--",
			".",
			":(top,exclude)node_modules",
		],
		dir,
	);
	if (out === null) return null;
	const paths = out
		.split("\n")
		.filter(Boolean)
		.map((l) => l.slice(3));
	const present = paths.filter((p) =>
		fs.statSync(path.join(dir, p), { throwIfNoEntry: false })?.isFile(),
	);
	const ids =
		present.length > 0
			? gitRead(
					["hash-object", "--stdin-paths"],
					dir,
					undefined,
					`${present.join("\n")}\n`,
				)
			: "";
	if (ids === null) return null;
	const blobs = new Map(present.map((p, i) => [p, ids.split("\n")[i]]));
	return paths.map((p) => `${p}\0${blobs.get(p) ?? "gone"}`).sort();
}

/**
 * @param {string} commonDir
 * @param {string} label
 * @returns {{at: number, ref: string, dirt: string[], file: string}[]}
 */
function readWorktreeMarkers(commonDir, label) {
	const dir = path.join(commonDir, FILED_DIR);
	const prefix = worktreePrefix(label);
	const names = orFallback(
		() => fs.readdirSync(dir),
		/** @type {string[]} */ ([]),
	);
	return names
		.filter((n) => n.startsWith(prefix) && n.endsWith(".json"))
		.flatMap((n) => {
			const file = path.join(dir, n);
			const m = readMarker(file);
			return m?.ref ? [{ ...m, ref: m.ref, file }] : [];
		});
}

/**
 * @param {string} commonDir
 * @param {string} label
 * @param {string[]} [dirt]
 * @returns {string|null}
 */
function readWorktreeFiling(commonDir, label, dirt) {
	const want = dirt?.join("\n");
	let best = { at: -1, ref: /** @type {string|null} */ (null) };
	for (const m of readWorktreeMarkers(commonDir, label)) {
		if (want !== undefined && m.dirt.join("\n") !== want) continue;
		if (m.at > best.at) best = m;
	}
	return best.ref;
}

/**
 * @param {string} commonDir
 * @param {string} label
 * @returns {string[]}
 */
const readWorktreeRefs = (commonDir, label) => [
	...new Set(readWorktreeMarkers(commonDir, label).map((m) => m.ref)),
];

/**
 * @param {string} commonDir
 * @returns {string[]}
 */
function readFiledWorktrees(commonDir) {
	const dir = path.join(commonDir, FILED_DIR);
	const names = orFallback(
		() => fs.readdirSync(dir),
		/** @type {string[]} */ ([]),
	);
	const labels = names
		.filter((n) => n.startsWith(WORKTREE_MARK) && n.endsWith(".json"))
		.map((n) => readMarker(path.join(dir, n))?.worktree ?? null)
		.filter((label) => label !== null);
	return [...new Set(labels)];
}

/**
 * @param {string} commonDir
 * @param {string} label
 */
function dropWorktreeFilings(commonDir, label) {
	const dir = path.join(commonDir, FILED_DIR);
	const prefix = worktreePrefix(label);
	const names = orFallback(
		() => fs.readdirSync(dir),
		/** @type {string[]} */ ([]),
	);
	for (const n of names)
		if (n.startsWith(prefix)) fs.rmSync(path.join(dir, n), { force: true });
}

/**
 * @param {string} commonDir
 * @param {string} label
 * @param {string} ref
 */
function dropWorktreeFiling(commonDir, label, ref) {
	for (const m of readWorktreeMarkers(commonDir, label))
		if (m.ref === ref) fs.rmSync(m.file, { force: true });
}

/**
 * @param {string} dir
 */
function buildWaysOut(dir) {
	const q = foldHomeWord(dir);
	return {
		land: `cd ${q} && ${scriptCommand("session-checkout.js")} land`,
		removeLanded: `${scriptCommand("remove-orphaned-worktree.js")} ${q}`,
		remove: `git worktree remove --force ${q}`,
	};
}

module.exports = {
	FILED_DIR,
	buildWaysOut,
	dropWorktreeFiling,
	dropWorktreeFilings,
	markerName,
	parseFilingRef,
	readFiledWorktrees,
	readMarker,
	readWorktreeEdits,
	readWorktreeFiling,
	readWorktreeRefs,
	stateTag,
};
