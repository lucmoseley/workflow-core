const fs = require("node:fs");
const path = require("node:path");
const { claimByArbiter } = require("./script-claim.js");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught, orFallback } = require("./caught.js");
const { dataOrNull, readText } = require("./file-read.js");
const { loadedSources } = require("./loaded-graph.mts");
const { coreRoot } = require("./script-path.js");
const { EDGES_FILE } = require("./test-pass-marker.js");
const arbiterStore = require("./arbiter-store");
const {
	buildManifestText,
	readUnstagedNewFiles,
	buildRefreshHint,
	render: renderReadEdges,
} = require("./read-edges-render.js");

// workflow-core#5579
/**
 * @typedef {{ root: string, loaded: Map<string, string> }} RenderSnapshot
 */

/** @returns {RenderSnapshot} */
function readLoadedRender() {
	const root = coreRoot();
	const loaded = loadedSources(
		[require.resolve("./read-edges-render.js")],
		root,
	);
	return { root, loaded };
}

const RENDER_SNAPSHOT = readLoadedRender();

/** @param {string} p */
const realOrSelf = (p) => orFallback(() => fs.realpathSync(p), path.resolve(p));

/**
 * @param {string} root
 * @param {string} home
 * @param {RenderSnapshot} [snapshot]
 * @returns {string|null}
 */
function renderDrift(root, home, { root: coreAt, loaded } = RENDER_SNAPSHOT) {
	if (realOrSelf(coreAt) !== realOrSelf(home)) return null;
	if (loaded.size === 0)
		return "read-edges-render.js, from outside the core root";
	for (const [rel, text] of loaded) {
		const now = readText(path.join(root, rel));
		if (now.state !== "read" || now.data !== text) return rel;
	}
	return null;
}

/** @param {string} drift */
const driftClause = (drift) =>
	`the render code this run loaded (${drift}) differs from the tree it renders`;

/**
 * @typedef {(file: string, session: string|null, cwd: string) => import("./script-claim.js").ClaimResult} ClaimFn
 * @type {ClaimFn}
 */
function claimWithArbiter(file, session, cwd) {
	return claimByArbiter(file, { session, cwd });
}

/**
 * @param {string} home
 * @param {string} text
 * @param {{ given: string|null, session: string|null, claimFn: ClaimFn,
 *   err: { write: (s: string) => unknown } }} by
 * @returns {string|null}
 */
function writeShared(home, text, { given, session, claimFn, err }) {
	const shared = readText(path.join(home, EDGES_FILE));
	if (shared.state === "unreadable")
		return `it would not read (${shared.message})`;
	if (dataOrNull(shared) !== given)
		return "it holds an edit this run was not given";
	const file = path.join(home, EDGES_FILE);
	const claim = claimFn(file, session, home);
	if (claim.outcome === "refused") return claim.why;
	if (claim.warning) err.write(`${claim.warning}\n`);
	try {
		writeFileAtomic(file, text);
		return null;
	} catch (error) {
		return caught(error).message;
	}
}

/**
 * @param {string} dir
 * @param {string} home
 * @param {{ sessionId: string|null,
 *   ledger?: Pick<import("./own-selection.js").Ledger, "readWritesBy"> }} by
 * @returns {Record<string, string[]>}
 */
function renderFreshEdges(dir, home, { sessionId, ledger = arbiterStore }) {
	const own = sessionId ? ledger.readWritesBy(sessionId, home) : null;
	const leaveOut = own
		? readUnstagedNewFiles(home).filter((p) => !own.includes(p))
		: [];
	return renderReadEdges(dir, { leaveOut }).edges;
}

/**
 * @typedef {{ given: string|null, text: string }} Rewrite
 * @typedef {{ write: (s: string) => unknown }} Writer
 */

/**
 * @param {() => Record<string, string[]>} render
 * @param {{ root: string, home: string, snapshot?: RenderSnapshot, err: Writer }} at
 * @returns {{ edges: null, rewrite: null } | { edges: Record<string, string[]>, rewrite: Rewrite|null }}
 */
function rewriteManifest(render, { root, home, snapshot, err }) {
	const drift = renderDrift(root, home, snapshot);
	if (drift) {
		err.write(
			`${EDGES_FILE} left alone: ${driftClause(drift)}, so its render is not that tree's. ${buildRefreshHint()} (workflow-core#5579).\n`,
		);
		return { edges: null, rewrite: null };
	}
	let rendered;
	try {
		rendered = render();
	} catch (error) {
		err.write(
			`${EDGES_FILE} not brought up to date before the run (the tree would not render: ${caught(error).message}). ${buildRefreshHint()} (workflow-core#1860).\n`,
		);
		return { edges: null, rewrite: null };
	}
	const text = buildManifestText(rendered);
	const ours = readText(path.join(root, EDGES_FILE));
	if (ours.state === "unreadable") {
		err.write(
			`${EDGES_FILE} not brought up to date before the run (${ours.message}). ${buildRefreshHint()} (workflow-core#1860).\n`,
		);
		return { edges: rendered, rewrite: null };
	}
	const given = dataOrNull(ours);
	if (given === text) return { edges: rendered, rewrite: null };
	try {
		writeFileAtomic(path.join(root, EDGES_FILE), text);
	} catch (error) {
		err.write(
			`${EDGES_FILE} not brought up to date before the run (${caught(error).message}). ${buildRefreshHint()} (workflow-core#1860).\n`,
		);
		return { edges: rendered, rewrite: null };
	}
	return { edges: rendered, rewrite: { given, text } };
}

/**
 * @param {string} home
 * @param {Rewrite} rewrite
 * @param {{ session: string|null, claimFn?: ClaimFn, out: Writer, err: Writer }} by
 */
function shareManifest(
	home,
	{ given, text },
	{ session, claimFn = claimWithArbiter, out, err },
) {
	if (dataOrNull(readText(path.join(home, EDGES_FILE))) === text) return;
	const why = writeShared(home, text, { given, session, claimFn, err });
	if (why) {
		err.write(
			`${EDGES_FILE}: the working tree's copy is left alone — ${why}. ${buildRefreshHint()} (workflow-core#1860).\n`,
		);
		return;
	}
	out.write(
		`${EDGES_FILE} brought up to date from the read graph this tree renders, before the run (workflow-core#1860) — commit it with your work.\n`,
	);
}

/**
 * @typedef {{ session: string|null,
 *   ledger?: Pick<import("./own-selection.js").Ledger, "readWritesBy">,
 *   render?: () => Record<string, string[]>, snapshot?: RenderSnapshot,
 *   err: Writer }} RenderBy
 */

/**
 * @param {string} dir
 * @param {string} home
 * @param {RenderBy} by
 * @returns {() => Record<string, string[]>}
 */
const snapshotRender = (dir, home, { session, ledger, render }) =>
	render ??
	(() =>
		renderFreshEdges(dir, home, {
			sessionId: session,
			...(ledger ? { ledger } : {}),
		}));

/**
 * @param {string} dir
 * @param {string} home
 * @param {RenderBy} by
 */
const rewriteSnapshotManifest = (dir, home, by) =>
	rewriteManifest(snapshotRender(dir, home, by), {
		root: dir,
		home,
		...(by.snapshot ? { snapshot: by.snapshot } : {}),
		err: by.err,
	});

/**
 * @param {() => Record<string, string[]>} render
 * @param {{ root: string, home: string, session: string|null, claimFn?: ClaimFn,
 *   snapshot?: RenderSnapshot, out: Writer, err: Writer }} at
 * @returns {Record<string, string[]>|null}
 */
function freshenManifest(render, at) {
	const done = rewriteManifest(render, at);
	if (done.rewrite && at.home !== at.root)
		shareManifest(at.home, done.rewrite, at);
	return done.edges;
}

/**
 * @param {string} dir
 * @param {string} home
 * @param {RenderBy & { claimFn?: ClaimFn, out: Writer }} by
 */
const freshenSnapshotTree = (dir, home, by) =>
	freshenManifest(snapshotRender(dir, home, by), {
		...by,
		root: dir,
		home,
	});

module.exports = {
	driftClause,
	freshenSnapshotTree,
	rewriteSnapshotManifest,
	shareManifest,
	renderDrift,
};
