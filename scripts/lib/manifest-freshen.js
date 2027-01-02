const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught, orFallback } = require("./caught.js");
const { dataOrNull, readText } = require("./file-read.js");
const { loadedSources } = require("./loaded-graph.mts");
const { coreRoot } = require("./script-path.js");
const { EDGES_FILE } = require("./test-pass-marker.js");
const {
	buildManifestText,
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
 * @param {string} dir
 * @param {string} home
 * @param {{ render?: () => Record<string, string[]>, snapshot?: RenderSnapshot,
 *   err: { write: (s: string) => unknown } }} by
 * @returns {Record<string, string[]>|null}
 */
function freshenSnapshotTree(
	dir,
	home,
	{ render = () => renderReadEdges(dir).edges, snapshot, err },
) {
	const drift = renderDrift(dir, home, snapshot);
	if (drift) {
		err.write(
			`${EDGES_FILE} left alone: ${driftClause(drift)}, so its render is not that tree's. ${buildRefreshHint()} (workflow-core#5579).\n`,
		);
		return null;
	}
	let rendered;
	try {
		rendered = render();
	} catch (error) {
		err.write(
			`${EDGES_FILE} not brought up to date before the run (the tree would not render: ${caught(error).message}). ${buildRefreshHint()} (workflow-core#1860).\n`,
		);
		return null;
	}
	const text = buildManifestText(rendered);
	const file = path.join(dir, EDGES_FILE);
	const ours = readText(file);
	if (ours.state === "unreadable") {
		err.write(
			`${EDGES_FILE} not brought up to date before the run (${ours.message}). ${buildRefreshHint()} (workflow-core#1860).\n`,
		);
		return rendered;
	}
	if (dataOrNull(ours) === text) return rendered;
	try {
		writeFileAtomic(file, text);
	} catch (error) {
		err.write(
			`${EDGES_FILE} not brought up to date before the run (${caught(error).message}). ${buildRefreshHint()} (workflow-core#1860).\n`,
		);
	}
	return rendered;
}

module.exports = {
	driftClause,
	freshenSnapshotTree,
	renderDrift,
};
