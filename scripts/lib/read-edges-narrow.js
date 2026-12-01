// workflow-core#5954

const crypto = require("node:crypto");
const path = require("node:path");
const {
	buildDeriver,
	esmReach,
	gitOut,
	isScript,
	once,
	sortedEdges,
} = require("./test-read-edges.js");
const {
	OUT,
	buildManifestText,
	hasHead,
	readIndexBlobIds,
	readStagedStatuses,
	readTreeBlobIds,
} = require("./read-edges-render.js");
const { isJsTestFile } = require("./test-kind.mts");
const { gitOutcome } = require("./git.js");
const { readBytes } = require("./file-read.js");
const { asObject, stringMembers } = require("./json-shape.mts");

/** @typedef {import("./test-read-edges.js").Derivation} Derivation */

/**
 * @typedef {{ text: string, edges: Record<string, string[]>,
 *  tree: { tracked: Set<string>, read: (p: string) => string },
 *  warnings: string[], unseen: Record<string, import("./test-read-edges.js").Site[]> }} Narrowed
 */

const CONTENT_READ = [
	"*.js",
	"*.mjs",
	"*.cjs",
	"*.ts",
	"*.tsx",
	"*.mts",
	"*.cts",
	"*.sh",
	"*.patch",
	".husky/",
];

/**
 * @param {string} root
 * @param {string} p
 * @param {string} oid
 * @returns {string | undefined}
 */
function readIfIndexed(root, p, oid) {
	const got = readBytes(path.join(root, p));
	if (got.state !== "read") return;
	const bytes = got.data;
	const hash = crypto
		.createHash(oid.length === 64 ? "sha256" : "sha1")
		.update(`blob ${bytes.length}\0`)
		.update(bytes)
		.digest("hex");
	return hash === oid ? bytes.toString("utf8") : undefined;
}

/**
 * @param {string} root
 * @param {Map<string, string>} oids
 * @returns {(p: string) => string}
 */
function buildBlobReader(root, oids) {
	/** @type {Map<string, string>} */
	const kept = new Map();
	return (p) => {
		const had = kept.get(p);
		if (had !== undefined) return had;
		const oid = oids.get(p);
		if (!oid) throw new Error(`${p}: not in the tree`);
		const text =
			readIfIndexed(root, p, oid) ??
			gitOut(root, ["cat-file", "blob", oid]).toString("utf8");
		kept.set(p, text);
		return text;
	};
}

/**
 * @param {string} root
 * @param {string} test
 * @returns {string | undefined}
 */
function readNamingFile(root, test) {
	const stem = path.posix.basename(test).replace(/\.[^.]+$/, "");
	const r = gitOutcome(
		["grep", "--cached", "-l", "-z", "-F", "-e", stem, "--", ...CONTENT_READ],
		[1],
		root,
	);
	if (!r.ok) throw new Error(`git grep: ${r.why}`);
	return r.out
		.split("\0")
		.filter(Boolean)
		.find((f) => f !== test && f !== OUT);
}

/** @typedef {{ why: string }} FullOnly */

/** @typedef {{ head: Map<string, string>, staged: Map<string, string>, tests: string[] }} Shape */

/**
 * @param {string} root
 * @returns {Shape | FullOnly}
 */
function readShape(root) {
	if (!hasHead(root)) return { why: "there is no commit yet" };
	const head = readTreeBlobIds(root);
	if (!head.has(OUT)) return { why: "no manifest is committed" };
	const staged = readStagedStatuses(root);
	if (staged.size === 0) return { why: "nothing is staged" };
	for (const [file, status] of staged) {
		if (status !== "M")
			return { why: `${file} is staged ${status}, so the tracked set changes` };
		if (!isJsTestFile(file)) return { why: `${file} is staged and is no test` };
	}
	return { head, staged, tests: [...staged.keys()].sort() };
}

/**
 * @typedef {{ entries: Map<string, Set<string>>, tracked: Set<string>,
 *  read: (p: string) => string, headRead: (p: string) => string,
 *  staging: Set<string>, applied: Set<string>, warnings: string[],
 *  beforeOf: (t: string) => Derivation, afterOf: (t: string) => Derivation }} World
 */

/**
 * @param {string} root
 * @param {Shape} shape
 * @param {boolean} sites
 * @returns {World | FullOnly}
 */
function openWorld(root, { head, staged, tests }, sites) {
	const oids = readIndexBlobIds(root, head, staged);
	const tracked = new Set(oids.keys());
	const read = buildBlobReader(root, oids);
	const have = read(OUT);
	/** @type {Record<string, string[]>} */
	const committed = {};
	for (const [t, reads] of Object.entries(
		asObject(asObject(JSON.parse(have))?.edges) ?? {},
	))
		committed[t] = stringMembers(reads);
	if (buildManifestText(committed) !== have)
		return { why: "the committed manifest is not the generator's render" };
	for (const t of tests) {
		if (committed[t] && isScript(t))
			return { why: `a test reads ${t}, and its closure walks it` };
		const by = readNamingFile(root, t);
		if (by) return { why: `${by} names ${t}` };
	}
	/** @type {Map<string, string>} */
	const headSource = new Map(
		tests.map((t) => [
			t,
			gitOut(root, ["cat-file", "blob", String(head.get(t))]).toString("utf8"),
		]),
	);
	/** @param {string} p */
	const headRead = (p) => headSource.get(p) ?? read(p);
	const staging = new Set(tests);
	const atIndex = buildDeriver(tracked, read);
	const atHead = buildDeriver(tracked, headRead);
	return {
		entries: new Map(
			Object.entries(committed).map(([p, r]) => [p, new Set(r)]),
		),
		tracked,
		read,
		headRead,
		staging,
		applied: new Set(),
		warnings: atIndex.warnings,
		beforeOf: once((t) => atHead.derive(t)),
		afterOf: once((t) => atIndex.derive(t, { sites: sites && staging.has(t) })),
	};
}

/**
 * @typedef {{ t: string, before: Derivation, after: Derivation,
 *  reachBefore: Set<string>, reachAfter: Set<string> }} Step
 */

/**
 * @typedef {{ direct: true } | { direct: false, depth: number }} Kind
 */

/**
 * @param {World} world
 * @param {string} p
 * @param {Set<string>} readers
 * @returns {Kind | undefined}
 */
function kindOf(world, p, readers) {
	const pick =
		[...readers].find((r) => !world.staging.has(r)) ?? [...readers][0] ?? "";
	const d =
		world.staging.has(pick) && !world.applied.has(pick)
			? world.beforeOf(pick)
			: world.afterOf(pick);
	if (d.found.has(p)) return { direct: true };
	const depth = d.depths.get(p);
	return depth === undefined ? undefined : { direct: false, depth };
}

/** @param {string} p @returns {FullOnly} */
const stale = (p) => ({
	why: `the committed manifest's ${p} entry disagrees with its readers`,
});

/**
 * @param {World} world
 * @param {string} p
 * @param {string} t
 * @param {"direct" | "nearest"} kind
 * @returns {FullOnly | null}
 */
function dropReader(world, p, t, kind) {
	const rest = new Set(world.entries.get(p));
	rest.delete(t);
	if (rest.size === 0)
		return { why: `${p} loses its last ${kind} reader, ${t}` };
	world.entries.set(p, rest);
	return null;
}

/**
 * @param {World} world
 * @param {Step} step
 * @param {string} p
 * @returns {FullOnly | null}
 */
function moveDirect(world, { t, before }, p) {
	const readers = world.entries.get(p);
	if (before.found.has(p)) return null;
	if (!readers || readers.has(t)) {
		world.entries.set(p, new Set([t]));
		return null;
	}
	const kind = kindOf(world, p, readers);
	if (!kind) return stale(p);
	world.entries.set(p, kind.direct ? new Set([...readers, t]) : new Set([t]));
	return null;
}

/**
 * @param {World} world
 * @param {Step} step
 * @param {string} p
 * @returns {FullOnly | null}
 */
function leaveDirect(world, { t }, p) {
	const readers = world.entries.get(p);
	if (!readers?.has(t)) return stale(p);
	return dropReader(world, p, t, "direct");
}

/**
 * @param {Step} step
 * @param {string} p
 * @returns {FullOnly | null}
 */
function placeUnheld({ t, before, after, reachAfter }, p) {
	const to = after.depths.get(p);
	if (to === undefined || before.depths.has(p) || reachAfter.has(p))
		return null;
	return {
		why: `${t} reaches ${p}, which no entry holds, so whether another test imports it is unknown`,
	};
}

/**
 * @param {World} world
 * @param {Step} step
 * @param {string} p
 * @returns {FullOnly | null}
 */
function moveNearest(world, step, p) {
	const { t, before, after, reachBefore, reachAfter } = step;
	const from = before.depths.get(p);
	const to = after.depths.get(p);
	if (from === to && (reachBefore.has(p) || !reachAfter.has(p))) return null;
	const readers = world.entries.get(p);
	if (!readers) return placeUnheld(step, p);
	/** @type {Kind | undefined} */
	let kind;
	if (!readers.has(t)) kind = kindOf(world, p, readers);
	else if (from !== undefined) kind = { direct: false, depth: from };
	if (!kind) return stale(p);
	if (kind.direct) return null;
	if (reachAfter.has(p)) world.entries.delete(p);
	else if (to !== undefined && to < kind.depth)
		world.entries.set(p, new Set([t]));
	else if (to === kind.depth) world.entries.set(p, new Set([...readers, t]));
	else if (readers.has(t)) return dropReader(world, p, t, "nearest");
	return null;
}

/**
 * @param {World} world
 * @param {Step} step
 * @param {string} p
 * @returns {FullOnly | null}
 */
function moveEntry(world, step, p) {
	if (step.after.found.has(p)) return moveDirect(world, step, p);
	if (step.before.found.has(p)) return leaveDirect(world, step, p);
	if (isJsTestFile(p)) return null;
	return moveNearest(world, step, p);
}

/**
 * @param {World} world
 * @param {string} t
 * @returns {FullOnly | null}
 */
function applyTest(world, t) {
	const reachBefore = esmReach([t], world.tracked, world.headRead);
	const reachAfter = esmReach([t], world.tracked, world.read);
	for (const p of reachBefore)
		if (!reachAfter.has(p)) return { why: `${t}'s import reach loses ${p}` };
	/** @type {Step} */
	const step = {
		t,
		before: world.beforeOf(t),
		after: world.afterOf(t),
		reachBefore,
		reachAfter,
	};
	const touched = new Set([
		...step.before.found,
		...step.after.found,
		...step.before.depths.keys(),
		...step.after.depths.keys(),
		...[...reachAfter].filter((p) => !reachBefore.has(p)),
	]);
	for (const p of touched) {
		const why = moveEntry(world, step, p);
		if (why) return why;
	}
	world.applied.add(t);
	return null;
}

/**
 * @param {string} root
 * @param {{ sites?: boolean }} opts
 * @returns {Narrowed | FullOnly}
 */
function narrowedRender(root, { sites = false }) {
	const shape = readShape(root);
	if ("why" in shape) return shape;
	const world = openWorld(root, shape, sites);
	if ("why" in world) return world;
	for (const t of shape.tests) {
		const why = applyTest(world, t);
		if (why) return why;
	}
	const edges = sortedEdges(world.entries);
	/** @type {Narrowed["unseen"]} */
	const unseen = {};
	for (const t of shape.tests) {
		const found = world.afterOf(t).sites;
		if (found.length > 0) unseen[t] = found;
	}
	return {
		text: buildManifestText(edges),
		edges,
		tree: { tracked: world.tracked, read: world.read },
		warnings: world.warnings,
		unseen,
	};
}

module.exports = { narrowedRender };
