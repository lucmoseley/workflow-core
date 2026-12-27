const crypto = require("node:crypto");
const path = require("node:path");

const { manifestAt, readManifest } = require("./guard-cores.js");
const { dataOrThrow, readBytes } = require("./file-read.js");
const { COMMENT_LEAD, parseHeaderLines } = require("./guard-header.js");
const { parseEdges } = require("./guard-reach.js");
const {
	IMPLICIT_MANIFEST,
	buildAnchorRow,
	implicitRowOfText,
	hashedRowForm,
} = require("./registry-anchors-file.js");
const { isJsPath, PROGRAM_EXT_SOURCE } = require("./test-kind.mts");
const { isTreeMember } = require("./tree-members.js");

// guess, workflow-core#4901
const DIGEST_CHARS = 16;

/**
 * @typedef {object} TreeView
 * @property {string} key
 * @property {(rel: string) => boolean} has
 * @property {(rel: string) => Buffer | null} read
 * @property {() => import("./guard-cores.js").Manifest} manifest
 */

class ReadFault extends Error {}

/**
 * @param {string} base
 * @returns {TreeView}
 */
function buildDiskView(base) {
	/** @type {Map<string, boolean>} */
	const members = new Map();
	return {
		key: base,
		has: (rel) => {
			const known = members.get(rel) ?? isTreeMember(base, rel);
			members.set(rel, known);
			return known;
		},
		read: (rel) => dataOrThrow(readBytes(path.join(base, rel))),
		manifest: () => readManifest(manifestAt(base)),
	};
}

/**
 * @typedef {object} Source
 * @property {string} text
 * @property {crypto.Hash} hash
 * @property {string[]} deps
 * @property {Set<string>} runs
 * @property {string[] | null} named
 */

/** @type {WeakMap<TreeView, Map<string, Source | null>>} */
const sourcesOf = new WeakMap();

/**
 * @param {TreeView} view
 * @param {string} rel
 * @returns {Source | null}
 */
function readSource(view, rel) {
	let sources = sourcesOf.get(view);
	if (!sources) {
		sources = new Map();
		sourcesOf.set(view, sources);
	}
	let source = sources.get(rel);
	if (source === undefined) {
		const bytes = view.read(rel);
		source = bytes === null ? null : parseSource(view, rel, bytes);
		sources.set(rel, source);
	}
	return source;
}

/**
 * @param {TreeView} view
 * @param {string} rel
 * @param {Buffer} bytes
 * @returns {Source}
 */
function parseSource(view, rel, bytes) {
	const text = bytes.toString("utf8");
	const header = text.includes(RUNS_MARK) ? parseHeaderLines(text) : [];
	return {
		text,
		hash: crypto.createHash("sha256").update(bytes),
		...parseSourcedBy(view, rel, text),
		named: isGateStack(header)
			? headerNamed(header).filter((p) => view.has(p))
			: null,
	};
}

/**
 * @param {TreeView} view
 * @param {string} rel
 * @param {string} text
 */
function parseSourcedBy(view, rel, text) {
	const kept = parseEdges(rel, text, {
		...readOptsIn(view),
		kinds: DEP_KINDS,
	}).filter(isDep);
	const deps = [...new Set(kept.map((e) => e.to))].sort();
	const linked = new Set(kept.filter((e) => e.kind !== "run").map((e) => e.to));
	return {
		deps,
		runs: new Set(
			kept
				.filter((e) => e.kind === "run" && !linked.has(e.to))
				.map((e) => e.to),
		),
	};
}

const DEP_KINDS = /** @type {import("./guard-reach.js").EdgeKind[]} */ ([
	"source",
	"require",
	"import",
	"run",
	"manifest-core",
]);

/**
 * @param {string} base
 */
const readOptsOf = (base) => readOptsIn(buildDiskView(base));

/**
 * @param {TreeView} view
 */
function readOptsIn(view) {
	return { isFile: view.has, manifest: view.manifest };
}

/**
 * @param {import("./guard-reach.js").Edge} edge
 */
function isDep(edge) {
	if (edge.kind === "require" || edge.kind === "import")
		return edge.to.startsWith("scripts/lib/") && isJsPath(edge.to);
	if (edge.kind === "source") return edge.to.split("/").includes("lib");
	return edge.kind !== "run" || edge.to.startsWith("scripts/");
}

const RUNS_MARK = "RUNS:";
const RUNS_GATES_RE = new RegExp(
	`${COMMENT_LEAD}${RUNS_MARK}[ \\t]*gates\\s*[—:-]\\s*\\S`,
);
const NAMED_SCRIPT_RE = new RegExp(
	String.raw`\bscripts\/[\w./-]+${PROGRAM_EXT_SOURCE}\b`,
	"g",
);

/** @param {string[]} header */
function isGateStack(header) {
	return header.some((line) => RUNS_GATES_RE.test(line));
}

/** @param {string[]} header */
function headerNamed(header) {
	return header.flatMap((line) =>
		[...line.matchAll(NAMED_SCRIPT_RE)].map((m) => m[0]),
	);
}

/**
 * @typedef {object} Digest
 * @property {string | null} digest
 * @property {string | null} own
 * @property {string | null} row
 * @property {Set<string>} hashed
 * @property {Set<string>} absent
 */

/**
 * @param {string} base
 * @param {string} rel
 * @returns {Digest}
 */
function digestOf(base, rel) {
	return digestIn(buildDiskView(base), rel);
}

/**
 * @param {TreeView} view
 * @param {string} rel
 * @returns {Digest}
 */
function digestIn(view, rel) {
	const out = { hashed: new Set(), absent: new Set() };
	const closure = hashClosure(view, rel, out, false);
	if (closure === null) return { digest: null, own: null, row: null, ...out };
	const digest = withImplicitRow(view, rel, closure, out);
	const { hash } = /** @type {Source} */ (readSource(view, rel));
	const own = withImplicitRow(view, rel, shortHex(hash.copy()), out);
	return { digest, own, row: buildAnchorRow(digest, own), ...out };
}

/** @param {crypto.Hash} hash */
const shortHex = (hash) => hash.digest("hex").slice(0, DIGEST_CHARS);

/**
 * @param {TreeView} view
 * @param {string} rel
 * @param {string} closure
 * @param {{ hashed: Set<string> }} acc
 */
function withImplicitRow(view, rel, closure, acc) {
	const text = view.has(IMPLICIT_MANIFEST) ? readImplicitText(view) : null;
	const row = text === null ? null : implicitRowOfText(view.key, text, rel);
	if (row === null) return closure;
	acc.hashed.add(IMPLICIT_MANIFEST);
	return shortHex(
		crypto
			.createHash("sha256")
			.update(closure)
			.update(`\0${hashedRowForm(row)}`),
	);
}

/**
 * @param {TreeView} view
 * @returns {string | null}
 */
function readImplicitText(view) {
	try {
		return readSource(view, IMPLICIT_MANIFEST)?.text ?? null;
	} catch (e) {
		if (e instanceof ReadFault) throw e;
		return null;
	}
}

/**
 * @param {TreeView} view
 * @param {string} rel
 * @param {{ hashed: Set<string>, absent: Set<string> }} acc
 * @param {boolean} inStack
 * @returns {string | null}
 */
function hashClosure(view, rel, acc, inStack) {
	if (acc.hashed.has(rel)) return null;
	acc.hashed.add(rel);
	// workflow-core#4517
	if (!view.has(rel)) return null;
	try {
		const source = readSource(view, rel);
		if (source === null) return null;
		const hash = source.hash.copy();
		const named = inStack ? null : source.named;
		const stack = inStack || named !== null;
		for (const lib of source.deps) {
			const onlyRun = source.runs.has(lib);
			const input = depInput(view, lib, acc, { stack, onlyRun });
			if (input !== null) hash.update(input);
		}
		for (const p of named ?? []) {
			acc.hashed.add(p);
			hash.update(`\0${p}\0`);
			const namedBytes = view.read(p);
			if (namedBytes !== null) hash.update(namedBytes);
		}
		return shortHex(hash);
	} catch (e) {
		if (e instanceof ReadFault) throw e;
		return null;
	}
}

/**
 * @param {TreeView} view
 * @param {string} lib
 * @param {{ hashed: Set<string>, absent: Set<string> }} acc
 * @param {{ stack: boolean, onlyRun: boolean }} how
 * @returns {string | null}
 */
function depInput(view, lib, acc, { stack, onlyRun }) {
	if (stack && onlyRun) return null;
	if (view.has(lib))
		return `\0${lib}\0${hashClosure(view, lib, acc, stack) || ""}`;
	acc.hashed.add(lib);
	acc.absent.add(lib);
	return onlyRun ? null : `\0${lib}\0`;
}

/**
 * workflow-core#6326
 * @param {Record<string, string>} anchors
 * @param {string} p
 */
const isHashCandidate = (anchors, p) =>
	p in anchors || p.startsWith("scripts/") || p.split("/").includes("lib");

module.exports = {
	DEP_KINDS,
	ReadFault,
	buildDiskView,
	digestIn,
	digestOf,
	isDep,
	isHashCandidate,
	readOptsOf,
};
