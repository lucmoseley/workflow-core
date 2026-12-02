const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pidAlive } = require("./arbiter-proc.js");
const { orFallback } = require("./caught.js");
const { asObject, stringMembers } = require("./json-shape.mts");
const { requiredGroup } = require("./regex-group.mts");
const { gitRead } = require("./dirty-tree.js");
const { scriptPath } = require("./script-path.js");
const { shellQuote } = require("./sh-quote.mts");

const FILED_DIR = "orphaned-edits-filed";

// guess, #4439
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
 * @returns {{at: number, ref: string|null, dirt: string[]}|null}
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
		};
	}, null);
}

/** @param {string} label */
const worktreePrefix = (label) =>
	`wt-${hashOf(label).slice(0, WORKTREE_KEY_HEX)}-`;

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
 * @returns {{at: number, ref: string, dirt: string[]}[]}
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
			const m = readMarker(path.join(dir, n));
			return m?.ref ? [{ ...m, ref: m.ref }] : [];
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

const MARKER_ASIDE = /^[^.]+\.json\.(\d+)\.[0-9a-f]{8}\.tmp$/;

/** @param {string} dir */
function sweepDeadAsides(dir) {
	const names = orFallback(
		() => fs.readdirSync(dir),
		/** @type {string[]} */ ([]),
	);
	for (const n of names) {
		const m = MARKER_ASIDE.exec(n);
		if (m && !pidAlive(Number(requiredGroup(m, 1, MARKER_ASIDE))))
			fs.rmSync(path.join(dir, n), { force: true });
	}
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
 * @param {string} dir
 */
function buildWaysOut(dir) {
	const q = shellQuote(dir);
	return {
		land: `cd ${q} && node ${scriptPath("session-checkout.js")} land`,
		removeLanded: `node ${scriptPath("remove-orphaned-worktree.js")} ${q}`,
		remove: `git worktree remove --force ${q}`,
	};
}

module.exports = {
	FILED_DIR,
	buildWaysOut,
	dropWorktreeFilings,
	markerName,
	parseFilingRef,
	readMarker,
	readWorktreeEdits,
	readWorktreeFiling,
	readWorktreeRefs,
	stateTag,
	sweepDeadAsides,
};
