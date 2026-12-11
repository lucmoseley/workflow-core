const crypto = require("node:crypto");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { caught, orFallback } = require("./caught.js");
const { readCommit } = require("./commit-sha.js");
const { loadShfmt } = require("./formatters.js");
const { SHORT_SHA } = require("./git.js");
const { NO_CEILING } = require("./git-ceiling.js");
const { MANIFEST_REL, parseManifest } = require("./guard-cores.js");
const { asObject, isStrings } = require("./json-shape.mts");
const { hasLine } = require("./marker-line.js");
const { parseEdges, walkReach, walkReachAll } = require("./guard-reach.js");
const {
	firstUnreadInjection,
	namesAnEmission,
} = require("./rule-emission-calls.js");
const { buildBareCitationGrep } = require("./cited-issues.js");
const { RULES_DIR } = require("./rule-text.js");
const { SURFACE_ANCHORS } = require("./surface-anchors-file.mts");
const { scriptPath } = require("./script-path.js");
const { isUnder } = require("./is-under.mts");
const { isJsPath, isProgramPath } = require("./test-kind.mts");

const DIGEST_HEX_LENGTH = 16;

/** @typedef {{ disk?: boolean, ceiling?: import("./git-ceiling.js").GitCeiling }} CensusReadOpts */

class DigestUnavailable extends Error {}

const MODULE_EDGES = /** @type {const} */ (["require", "import"]);

// guess, #3167
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

const LIB_DIR = "lib";
const SCRIPTS_DIR = "scripts";
const COMPOSED_BINDINGS = ["decide", "buildHostPorts"];
const KIT_LIBS = new Set([
	"guard-entry.js",
	"shell-parse.js",
	"shell-words.js",
]);
/**
 * @typedef {{ root: string, commit: string | null, tree: Map<string, string> | null,
 *   disk: boolean, ceiling: import("./git-ceiling.js").GitCeiling }} Snapshot
 */

/** @type {Map<string, Map<string, string>>} */
const treeByCommit = new Map();
/** @type {Map<string, Buffer>} */
const bytesByBlob = new Map();
/** @type {Map<string, number>} */
const sizeByBlob = new Map();
/** @type {Map<string, string[]>} */
const ruleFilesByBlob = new Map();
/** @type {Map<string, string | Buffer>} */
const codeByBlobAndExt = new Map();

/**
 * @param {string} root
 * @param {string} rev
 * @param {CensusReadOpts} [opts]
 * @returns {Snapshot}
 */
function readSnapshot(root, rev, { disk = true, ceiling = NO_CEILING } = {}) {
	/** @param {string[]} args @param {string} what */
	const git = (args, what) =>
		String(
			ceiling.git(
				["-C", root, ...args],
				{
					encoding: "utf8",
					maxBuffer: GIT_MAX_BUFFER,
					stdio: ["ignore", "pipe", "ignore"],
				},
				what,
			),
		);
	/** @type {import("./git.js").GitReader} */
	const read = (args, noMatch) => {
		try {
			return { ok: true, out: git(args, `git rev-parse ${rev}`) };
		} catch (e) {
			const { status, message } = caught(e);
			if (typeof status !== "number") throw e;
			return noMatch.includes(status)
				? { ok: true, out: "" }
				: { ok: false, why: message };
		}
	};
	const r = readCommit(read, rev);
	if (!r.ok || r.sha === null)
		return { root, commit: null, tree: null, disk, ceiling };
	const commit = r.sha;
	let tree = treeByCommit.get(commit);
	if (tree === undefined) {
		tree = new Map();
		for (const entry of git(
			["ls-tree", "-r", "-l", "-z", "--full-tree", commit],
			`git ls-tree ${rev}`,
		).split("\0")) {
			const tab = entry.indexOf("\t");
			const [, type, oid, size] = entry.slice(0, tab).split(/ +/);
			if (type !== "blob" || !oid) continue;
			tree.set(entry.slice(tab + 1), oid);
			sizeByBlob.set(oid, Number(size));
		}
		treeByCommit.set(commit, tree);
	}
	return { root, commit, tree, disk, ceiling };
}

/**
 * @param {Snapshot} snap
 * @param {Iterable<string>} rels
 */
function prefetch(snap, rels) {
	prefetchAcross([[snap, rels]]);
}

/** @param {[Snapshot, Iterable<string>][]} reads */
function prefetchAcross(reads) {
	/** @type {Map<string, string>} */
	const unread = new Map();
	for (const [snap, rels] of reads)
		for (const rel of rels) {
			const oid = snap.tree?.get(rel);
			if (oid !== undefined && !bytesByBlob.has(oid) && !unread.has(oid))
				unread.set(oid, rel);
		}
	const snap = reads[0]?.[0];
	if (snap === undefined) return;
	for (const { batch, bytes } of batchesUnder(unread, GIT_MAX_BUFFER))
		readBatch(snap, batch, bytes);
}

// guess, #6326
const BATCH_ANSWER_OVERHEAD = 32;

/** @param {string} oid */
const answerBytes = (oid) =>
	(sizeByBlob.get(oid) ?? 0) + oid.length + BATCH_ANSWER_OVERHEAD;

/**
 * #6326
 * @param {Map<string, string>} unread
 * @param {number} cap
 * @returns {{ batch: Map<string, string>, bytes: number }[]}
 */
function batchesUnder(unread, cap) {
	/** @type {{ batch: Map<string, string>, bytes: number }[]} */
	const batches = [];
	let batch = new Map();
	let bytes = 0;
	for (const [oid, rel] of unread) {
		const answer = answerBytes(oid);
		if (batch.size > 0 && bytes + answer > cap) {
			batches.push({ batch, bytes });
			batch = new Map();
			bytes = 0;
		}
		batch.set(oid, rel);
		bytes += answer;
	}
	if (batch.size > 0) batches.push({ batch, bytes });
	return batches;
}

/**
 * @param {Snapshot} snap
 * @param {Map<string, string>} unread
 * @param {number} bytes
 */
function readBatch(snap, unread, bytes) {
	const what = `git cat-file --batch of ${[...new Set(unread.values())].join(", ")}`;
	const out = /** @type {Buffer} */ (
		snap.ceiling.git(
			["-C", snap.root, "cat-file", "--batch"],
			{
				input: `${[...unread.keys()].join("\n")}\n`,
				maxBuffer: Math.max(GIT_MAX_BUFFER, bytes),
				stdio: ["pipe", "pipe", "ignore"],
			},
			what,
		)
	);
	let at = 0;
	while (at < out.length) {
		const eol = out.indexOf(0x0a, at);
		const header = out.subarray(at, eol).toString();
		const [oid, , size] = header.split(" ");
		if (!oid || !/^\d+$/.test(size ?? ""))
			throw new Error(`${what} answered \`${header}\`, not an object`);
		const end = eol + 1 + Number(size);
		bytesByBlob.set(oid, out.subarray(eol + 1, end));
		at = end + 1;
	}
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 * @returns {Buffer | null}
 */
function readAt(snap, rel) {
	const oid = snap.tree?.get(rel);
	if (oid !== undefined) {
		prefetch(snap, [rel]);
		return bytesByBlob.get(oid) ?? null;
	}
	if (!snap.disk) return null;
	try {
		return fs.readFileSync(path.join(snap.root, rel));
	} catch {
		return null;
	}
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 * @returns {string[]}
 */
function readLibRuleFiles(snap, rel) {
	const oid = snap.tree?.get(rel);
	const cached = oid === undefined ? undefined : ruleFilesByBlob.get(oid);
	if (cached !== undefined) return cached;
	const bytes = readAt(snap, rel);
	if (bytes === null) return [];
	const files = namesAnEmission(bytes.toString("utf8"))
		? ruleFilesIn(rel, String(readCode(snap, rel)))
		: [];
	if (oid !== undefined) ruleFilesByBlob.set(oid, files);
	return files;
}

const REACH = {
	follow: MODULE_EDGES,
	keep: (/** @type {import("./guard-reach.js").Edge} */ e) => isJsPath(e.to),
};

/**
 * @param {Snapshot} snap
 * @param {string[]} rels
 */
function readTexts(snap, rels) {
	return rels.map((rel) => readAt(snap, rel)?.toString("utf8") ?? null);
}

/**
 * @param {Snapshot} snap
 * @param {string[]} starts
 * @returns {{ ruleFiles: string[], modules: string[] }}
 */
function readDeeperReach(snap, starts) {
	const walked = walkReach(
		starts,
		(paths) => {
			prefetch(snap, paths);
			return readTexts(snap, paths);
		},
		REACH,
	);
	/** @type {Set<string>} */
	const files = new Set();
	const modules = [...walked.keys()].filter((rel) => !starts.includes(rel));
	for (const rel of modules)
		for (const file of readLibRuleFiles(snap, rel)) files.add(file);
	return { ruleFiles: [...files].sort(), modules };
}

/** @param {[Snapshot, string[]][]} reads */
function prefetchReach(reads) {
	prefetchAcross(reads.map(([snap, rels]) => [snap, [...rels, MANIFEST_REL]]));
	const starts = reads.map(([snap, rels]) => [
		...rels,
		...rels
			.filter((rel) => readAt(snap, rel) !== null)
			.flatMap((rel) => readHosts(snap, rel)),
	]);
	const reached = walkReachAll(
		starts,
		(levels) => {
			prefetchAcross(levels.map((level, i) => [snapAt(reads, i), level]));
			return levels.map((level, i) => readTexts(snapAt(reads, i), level));
		},
		REACH,
	);
	prefetchAcross(
		reached.map((files, i) => {
			const snap = snapAt(reads, i);
			return [
				snap,
				[...files.keys()].flatMap((rel) => readLibRuleFiles(snap, rel)),
			];
		}),
	);
}

/**
 * @param {[Snapshot, string[]][]} reads
 * @param {number} i
 * @returns {Snapshot}
 */
function snapAt(reads, i) {
	return /** @type {[Snapshot, string[]]} */ (reads[i])[0];
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 * @returns {string[]}
 */
function readHosts(snap, rel) {
	return parseEdges(rel, "", {
		kinds: ["host"],
		manifest: () => readManifestAt(snap),
	}).map((e) => e.to);
}

/**
 * @param {Snapshot} snap
 * @returns {import("./guard-cores.js").Manifest | null}
 */
function readManifestAt(snap) {
	const bytes = readAt(snap, MANIFEST_REL);
	if (bytes === null) return null;
	try {
		return parseManifest(JSON.parse(bytes.toString("utf8")));
	} catch (e) {
		throw new DigestUnavailable(
			`${MANIFEST_REL} will not read as a manifest (${caught(e).message}), so the host ports a core composes cannot be read.`,
			{ cause: e },
		);
	}
}

/** @type {any} */
let typescript;

function loadTypescript() {
	if (typescript) return typescript;
	for (const from of [path.join(process.cwd(), "package.json"), __filename]) {
		const loaded = orFallback(() => createRequire(from)("typescript"), null);
		if (loaded) {
			typescript = loaded;
			return typescript;
		}
	}
	throw new DigestUnavailable(
		"typescript is not installed, so no JavaScript guard can be digested — run npm install.",
	);
}

/**
 * @param {string} rel
 * @param {Buffer} bytes
 * @returns {string | Buffer}
 */
function codeOf(rel, bytes) {
	if (rel.endsWith(".sh")) {
		const format = loadShfmt();
		if (!format)
			throw new DigestUnavailable(
				"@wasm-fmt/shfmt is not installed, so no shell guard can be digested — run npm install.",
			);
		try {
			return format(bytes.toString("utf8"), rel, { minify: true });
		} catch {
			return bytes;
		}
	}
	if (isJsPath(rel)) {
		const ts = loadTypescript();
		return ts.transpileModule(bytes.toString("utf8"), {
			compilerOptions: {
				removeComments: true,
				target: ts.ScriptTarget.ESNext,
				module: ts.ModuleKind.Preserve,
				allowJs: true,
			},
			fileName: rel,
		}).outputText;
	}
	return bytes;
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 * @returns {string | Buffer | null}
 */
function readCode(snap, rel) {
	const oid = snap.tree?.get(rel);
	const key =
		oid === undefined ? undefined : `${oid}\0${path.posix.extname(rel)}`;
	const cached = key === undefined ? undefined : codeByBlobAndExt.get(key);
	if (cached !== undefined) return cached;
	const bytes = readAt(snap, rel);
	if (bytes === null) return null;
	const code = codeOf(rel, bytes);
	if (key !== undefined) codeByBlobAndExt.set(key, code);
	return code;
}

/**
 * @param {string} rel
 * @param {string | Buffer} code
 * @returns {string[]}
 */
function ruleFilesOf(rel, code) {
	if (isJsPath(rel)) return jsRuleFilesOf(rel, String(code));
	if (!rel.endsWith(".sh")) return [];
	return ruleFilesIn(rel, code.toString());
}

/**
 * @param {string} rel
 * @param {string} code
 * @returns {string[]}
 */
function jsRuleFilesOf(rel, code) {
	const unread = firstUnreadInjection(code);
	if (unread !== undefined)
		throw new DigestUnavailable(
			`${rel}: \`${code.slice(unread).split("\n")[0]}\` hands injectRules no literal id array, so the rule files it prints from cannot be read — list the ids as quoted literals.`,
		);
	return ruleFilesIn(rel, code);
}

/**
 * @param {string} rel
 * @param {string} code
 * @returns {string[]}
 */
function ruleFilesIn(rel, code) {
	return parseEdges(rel, code, { kinds: ["rule-file"] }).map((e) => e.to);
}

/**
 * @param {string} rel
 * @param {string | Buffer} code
 * @returns {string[]}
 */
function composedLibsOf(rel, code) {
	const dir = libDirOf(rel);
	if (dir === null) return [];
	const composes =
		path.posix.dirname(rel) === dir ? isNonKitLib : bindsComposition;
	return parseEdges(rel, String(code), { kinds: MODULE_EDGES })
		.filter(
			(e) => path.posix.dirname(e.to) === dir && isJsPath(e.to) && composes(e),
		)
		.map((e) => e.to);
}

/** @param {{ to: string }} edge */
const isNonKitLib = (edge) => !KIT_LIBS.has(path.posix.basename(edge.to));

/** @param {{ bindings?: string[] }} edge */
const bindsComposition = (edge) =>
	COMPOSED_BINDINGS.some((b) => edge.bindings?.includes(b));

/** @param {string} rel */
function libDirOf(rel) {
	if (!isJsPath(rel)) return null;
	const dir = path.posix.dirname(rel);
	return path.posix.basename(dir) === LIB_DIR
		? dir
		: path.posix.join(dir, LIB_DIR);
}

/**
 * @typedef {{ code: string | Buffer, libs: Map<string, string | Buffer | null>,
 *   ruleFiles: string[], unhashed: string[] }} Inputs
 */

/**
 * @param {Snapshot} snap
 * @param {string} rel
 * @returns {Inputs | null}
 */
function readInputs(snap, rel) {
	const code = readCode(snap, rel);
	if (code === null) return null;
	// #3129
	const ruleFiles = new Set(ruleFilesOf(rel, code));
	const { libs, unhashed } = isJsPath(rel)
		? readComposed(snap, rel, code, ruleFiles)
		: { libs: new Map(), unhashed: [] };
	prefetch(snap, ruleFiles);
	return { code, libs, ruleFiles: [...ruleFiles], unhashed };
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 * @param {string | Buffer} code
 * @param {Set<string>} ruleFiles
 * @returns {Pick<Inputs, "libs" | "unhashed">}
 */
function readComposed(snap, rel, code, ruleFiles) {
	const linked = [
		...new Set([...composedLibsOf(rel, code), ...readHosts(snap, rel)]),
	];
	prefetch(snap, linked);
	const composed = [...linked, ...readDirnamePrograms(snap, [rel, ...linked])];
	/** @type {Map<string, string | Buffer | null>} */
	const libs = new Map();
	for (const lib of composed) {
		const libCode = readCode(snap, lib);
		libs.set(lib, libCode);
		if (libCode !== null)
			for (const file of ruleFilesOf(lib, libCode)) ruleFiles.add(file);
	}
	const deeper = readDeeperReach(snap, [rel, ...composed]);
	for (const file of deeper.ruleFiles) ruleFiles.add(file);
	return {
		libs,
		unhashed: [
			MANIFEST_REL,
			...deeper.modules,
			...readDataInputs(snap, [rel, ...composed, ...deeper.modules]),
		],
	};
}

const DATA_EDGES = /** @type {const} */ ([
	...MODULE_EDGES,
	"dirname-path",
	"root-file",
]);

/**
 * #7020
 * @param {Snapshot} snap
 * @param {string[]} rels
 * @returns {string[]}
 */
function readDataInputs(snap, rels) {
	/** @type {Set<string>} */
	const inputs = new Set();
	for (const rel of rels.filter(isJsPath)) {
		const code = readAt(snap, rel);
		if (code === null) continue;
		for (const { to } of parseEdges(rel, code.toString("utf8"), {
			kinds: DATA_EDGES,
		}))
			if (!isProgramPath(to) && hasFile(snap, to)) inputs.add(to);
	}
	return [...inputs].sort();
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 */
const hasFile = (snap, rel) =>
	snap.tree
		? snap.tree.has(rel)
		: snap.disk &&
			fs
				.statSync(path.join(snap.root, rel), { throwIfNoEntry: false })
				?.isFile() === true;

/**
 * @param {Snapshot} snap
 * @param {string[]} rels
 * @returns {string[]}
 */
function readDirnamePrograms(snap, rels) {
	/** @type {Set<string>} */
	const inputs = new Set();
	for (const rel of rels.filter(isJsPath)) {
		const code = readCode(snap, rel);
		if (code === null) continue;
		for (const { to } of parseEdges(rel, String(code), {
			kinds: ["dirname-path"],
		}))
			if (!rels.includes(to) && isProgramPath(to) && readAt(snap, to) !== null)
				inputs.add(to);
	}
	return [...inputs].sort();
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 * @returns {string | null}
 */
function digestAt(snap, rel) {
	const inputs = readInputs(snap, rel);
	if (inputs === null) return null;
	const hash = crypto.createHash("sha256").update(inputs.code);
	for (const [lib, code] of inputs.libs)
		hash.update(`\0${lib}\0`).update(code ?? "\0absent");
	// #1914
	for (const file of inputs.ruleFiles)
		hash.update(`\0${file}\0`).update(readAt(snap, file) ?? "\0absent");
	return hash.digest("hex").slice(0, DIGEST_HEX_LENGTH);
}

/**
 * #7020
 * @typedef {{ rel: string, unhashed: boolean }} Reader
 */

/**
 * @typedef {(rel: string) => string[]} EntriesOf
 * @typedef {{ entriesOf?: EntriesOf, reads: Iterable<string>, priorOf?: () => Snapshot }} ReachIndex
 * @typedef {{ readersOf: (file: string) => Reader[], liveReads: () => string[] | null }} ChangedBy
 */

/**
 * @param {string} root
 * @param {string[]} rels
 * @param {string} rev
 * @param {CensusReadOpts & ReachIndex & { entriesOf: EntriesOf, priorRev?: string }} opts
 * @returns {ChangedBy}
 */
function guardsChangedBy(
	root,
	rels,
	rev,
	{ entriesOf, reads, priorRev, ...opts },
) {
	return readersAt(() => readSnapshot(root, rev, opts), rels, {
		entriesOf,
		reads,
		priorOf:
			priorRev === undefined
				? undefined
				: () => readSnapshot(root, priorRev, { ...opts, disk: false }),
	});
}

/**
 * @param {() => Snapshot} snapOf
 * @param {string[]} rels
 * @param {ReachIndex} index
 * @returns {ChangedBy}
 */
function readersAt(snapOf, rels, { entriesOf = () => [], reads, priorOf }) {
	const anchored = new Set(rels);
	const recorded = new Set(reads);
	/** @type {{ snap: Snapshot, readers: Map<string, Reader[]> } | undefined} */
	let built;
	/** @type {Map<string, Reader[]> | undefined} */
	let prior;
	return {
		readersOf: (file) => {
			if (anchored.has(file)) return [{ rel: file, unhashed: false }];
			if (!isPathAdmitted(file) && !recorded.has(file)) return [];
			if (built === undefined) {
				const snap = snapOf();
				built = { snap, readers: inputReaders(snap, rels, entriesOf) };
			}
			const now = built.readers.get(file) ?? [];
			if (priorOf === undefined || hasFile(built.snap, file)) return now;
			prior ??= inputReaders(priorOf(), rels, entriesOf);
			const known = new Set(now.map(({ rel }) => rel));
			return [
				...now,
				...(prior.get(file) ?? []).filter(({ rel }) => !known.has(rel)),
			];
		},
		liveReads: () => (built ? readsIn(built.snap, rels, built.readers) : null),
	};
}

/**
 * @param {Snapshot} snap
 * @param {string[]} rels
 * @param {EntriesOf} entriesOf
 * @returns {string[]}
 */
function readReachReads(snap, rels, entriesOf) {
	return readsIn(snap, rels, inputReaders(snap, rels, entriesOf));
}

/**
 * @param {Snapshot} snap
 * @param {string[]} rels
 * @param {Map<string, Reader[]>} readers
 * @returns {string[]}
 */
function readsIn(snap, rels, readers) {
	const reads = new Set(
		[...readers.keys()].filter((file) => !isPathAdmitted(file)),
	);
	for (const rel of new Set([...rels, ...readers.keys()])) {
		const code = isJsPath(rel) ? readAt(snap, rel) : null;
		if (code === null) continue;
		for (const { to } of parseEdges(rel, code.toString("utf8"), {
			kinds: ["root-file"],
		}))
			if (isUnbornFile(snap, to)) reads.add(to);
	}
	return [...reads].sort();
}

/**
 * @param {Snapshot} snap
 * @param {string} rel
 */
const isUnbornFile = (snap, rel) =>
	!isPathAdmitted(rel) && path.posix.extname(rel) !== "" && !hasFile(snap, rel);

/**
 * @param {Snapshot} snap
 * @param {string[]} rels
 * @param {EntriesOf} entriesOf
 * @returns {Map<string, Reader[]>}
 */
function inputReaders(snap, rels, entriesOf) {
	prefetchReach([[snap, rels]]);
	/** @type {Map<string, string[]>} */
	const entryReach = new Map();
	/** @param {string[]} entries */
	const reachOf = (entries) => {
		const key = entries.join("\0");
		const known = entryReach.get(key) ?? readEntryReach(snap, entries);
		entryReach.set(key, known);
		return known;
	};
	/** @type {Map<string, Reader[]>} */
	const readers = new Map();
	for (const rel of rels) {
		const inputs = readInputs(snap, rel);
		const hashed = new Set([
			...(inputs?.libs.keys() ?? []),
			...(inputs?.ruleFiles ?? []),
		]);
		const unhashed = [
			...(inputs?.unhashed ?? []),
			...reachOf([...new Set(entriesOf(rel))].sort()),
		];
		for (const file of new Set([...hashed, ...unhashed]))
			readers.set(file, [
				...(readers.get(file) ?? []),
				{ rel, unhashed: !hashed.has(file) },
			]);
	}
	return readers;
}

/**
 * @typedef {{ digest: string, verdictKey: string, payloads: unknown }} AnchorRow
 * @typedef {{ sha: string, payloads: string[] }} MovedAt
 * @typedef {{ rel: string, moved?: MovedAt }} ExpiredRow
 * @typedef {{ added: string[], dropped: string[] }} ReadsDrift
 * @typedef {{ rows: ExpiredRow[], reads: ReadsDrift | null }} CensusExpiry
 * @typedef {{ sha: string, before: Snapshot, quiet: string[] }} QuietCommit
 */

/**
 * @param {Snapshot} snap
 * @param {string[]} entries
 * @returns {string[]}
 */
function readEntryReach(snap, entries) {
	const present = entries.filter((rel) => readAt(snap, rel) !== null);
	if (present.length === 0) return [];
	const { modules } = readDeeperReach(snap, present);
	return [
		...present,
		...modules,
		...readDataInputs(snap, [...present, ...modules]),
	];
}

/**
 * @param {string[]} live
 * @param {Iterable<string>} recorded
 * @returns {ReadsDrift | null}
 */
function reachReadsDrift(live, recorded) {
	const was = new Set(recorded);
	const added = live.filter((rel) => !was.has(rel));
	const dropped = [...was].filter((rel) => !live.includes(rel));
	return added.length === 0 && dropped.length === 0 ? null : { added, dropped };
}

/** @returns {CensusExpiry} */
const nothingExpired = () => ({ rows: [], reads: null });

/**
 * @param {string} root
 * @param {{ guards: Record<string, AnchorRow>, reads: string[] }} anchors
 * @param {number} n
 * @param {Pick<CensusReadOpts, "ceiling"> & { since: string }} opts
 * @returns {CensusExpiry}
 */
function readExpiryByTicket(
	root,
	{ guards, reads },
	n,
	{ since, ceiling = NO_CEILING },
) {
	const rels = Object.keys(guards);
	if (rels.length === 0) return nothingExpired();
	/** @param {string[]} args */
	const git = (args) =>
		String(
			ceiling.git(
				["-C", root, ...args],
				{
					encoding: "utf8",
					maxBuffer: GIT_MAX_BUFFER,
					stdio: ["ignore", "pipe", "pipe"],
				},
				`git ${args[0]}`,
			),
		);
	// #1913
	const shas = git([
		"log",
		"-E",
		`--grep=${buildBareCitationGrep(n)}`,
		// #5947
		`--since=${since}`,
		"--format=%H",
		"HEAD",
	])
		.split("\n")
		.filter(Boolean);
	if (shas.length === 0) return nothingExpired();
	const log = git([
		"log",
		"--no-walk=unsorted",
		"--format=%x00%H",
		"--name-only",
		...shas,
	]);
	/** @type {Snapshot | undefined} */
	let head;
	const headSnap = () => {
		head ??= readSnapshot(root, "HEAD", { ceiling });
		return head;
	};
	const { readersOf, liveReads } = readersAt(headSnap, rels, {
		entriesOf: entriesIn(guards),
		reads,
	});
	const commits = readCommitsReaching(root, log, readersOf, ceiling);
	// #7726
	const live = liveReads();
	const drift = live === null ? null : reachReadsDrift(live, reads);
	if (commits.length === 0) return { rows: [], reads: drift };
	const reached = [...new Set(commits.flatMap((c) => c.touched))];
	prefetchReach([
		...commits.flatMap(({ touched, before, after }) => [
			/** @type {[Snapshot, string[]]} */ ([before, touched]),
			/** @type {[Snapshot, string[]]} */ ([after, touched]),
		]),
		[headSnap(), reached],
	]);
	const { changed, quiet } = splitByDigest(commits);
	const unanchored = new Set(
		rels.filter(
			(rel) =>
				changed.has(rel) && digestAt(headSnap(), rel) !== guards[rel]?.digest,
		),
	);
	const moved = readRowsMovedOrNone(root, guards, quiet, {
		skip: unanchored,
		ceiling,
	});
	return {
		rows: rels.flatMap((rel) => {
			if (unanchored.has(rel)) return [{ rel }];
			const at = moved.get(rel);
			return at ? [{ rel, moved: at }] : [];
		}),
		reads: drift,
	};
}

/**
 * @typedef {{ sha: string, touched: string[], unhashed: Set<string>, before: Snapshot, after: Snapshot }} ReachingCommit
 */

/**
 * @param {string} root
 * @param {string} log
 * @param {(file: string) => Reader[]} readersOf
 * @param {import("./git-ceiling.js").GitCeiling} ceiling
 * @returns {ReachingCommit[]}
 */
function readCommitsReaching(root, log, readersOf, ceiling) {
	return log
		.split("\0")
		.slice(1)
		.flatMap((entry) => {
			const [sha, ...files] = entry.split("\n").filter(Boolean);
			const readers = files.flatMap(readersOf);
			if (sha === undefined || readers.length === 0) return [];
			return [
				{
					sha,
					touched: [...new Set(readers.map(({ rel }) => rel))],
					unhashed: new Set(
						readers.filter((r) => r.unhashed).map(({ rel }) => rel),
					),
					before: readSnapshot(root, `${sha}^`, { disk: false, ceiling }),
					after: readSnapshot(root, sha, { ceiling }),
				},
			];
		});
}

/**
 * @param {ReachingCommit} commit
 * @param {string} rel
 * @returns {"moved" | "quiet" | "still"}
 */
function digestMoveAt({ unhashed, before, after }, rel) {
	const now = digestAt(after, rel);
	if (digestAt(before, rel) !== now) return "moved";
	return now !== null && unhashed.has(rel) ? "quiet" : "still";
}

/**
 * @param {ReachingCommit[]} commits
 * @returns {{ changed: Set<string>, quiet: QuietCommit[] }}
 */
function splitByDigest(commits) {
	/** @type {Set<string>} */
	const changed = new Set();
	/** @type {QuietCommit[]} */
	const quiet = [];
	for (const commit of commits) {
		/** @type {string[]} */
		const rows = [];
		for (const rel of commit.touched) {
			const move = digestMoveAt(commit, rel);
			if (move === "moved") changed.add(rel);
			else if (move === "quiet") rows.push(rel);
		}
		if (rows.length > 0)
			quiet.push({ sha: commit.sha, before: commit.before, quiet: rows });
	}
	return { changed, quiet };
}

/**
 * @param {string} root
 * @param {Record<string, AnchorRow>} guards
 * @param {QuietCommit[]} commits
 * @param {{ skip: Set<string>, ceiling: import("./git-ceiling.js").GitCeiling }} opts
 * @returns {Map<string, MovedAt>}
 */
function readRowsMovedOrNone(root, guards, commits, opts) {
	try {
		return readRowsMoved(root, guards, commits, opts);
	} catch (e) {
		if (opts.skip.size === 0 || !(e instanceof replayLib().PayloadFault))
			throw e;
		return new Map();
	}
}

/**
 * @param {string} root
 * @param {Record<string, AnchorRow>} guards
 * @param {QuietCommit[]} commits
 * @param {{ skip: Set<string>, ceiling: import("./git-ceiling.js").GitCeiling }} opts
 * @returns {Map<string, MovedAt>}
 */
function readRowsMoved(root, guards, commits, { skip, ceiling }) {
	/** @type {Map<string, MovedAt>} */
	const moved = new Map();
	for (const { sha, before, quiet } of commits) {
		const was = readAnchorRowsAt(before);
		const rows = payloadsToReplay(
			guards,
			quiet.filter(
				(rel) =>
					!skip.has(rel) &&
					!moved.has(rel) &&
					// #7477
					was[rel]?.verdictKey === guards[rel]?.verdictKey,
			),
		);
		if (Object.keys(rows).length === 0) continue;
		const out = replayLib().replayMoved(
			root,
			{ sha, rev: sha.slice(0, SHORT_SHA) },
			rows,
			{ ceiling },
		);
		for (const [rel, payloads] of Object.entries(out))
			moved.set(rel, { sha, payloads });
	}
	return moved;
}

/**
 * @param {Record<string, AnchorRow>} guards
 * @param {string[]} rels
 * @returns {Record<string, import("./census-replay.mts").Payload[]>}
 */
function payloadsToReplay(guards, rels) {
	/** @type {Record<string, import("./census-replay.mts").Payload[]>} */
	const rows = {};
	for (const rel of rels) {
		const payloads = replayLib().payloadsOf(rel, guards[rel]?.payloads);
		if (payloads.length > 0) rows[rel] = payloads;
	}
	return rows;
}

/**
 * @param {Snapshot} snap
 * @returns {Record<string, AnchorRow>}
 */
function readAnchorRowsAt(snap) {
	const bytes = readAt(snap, SURFACE_ANCHORS);
	return bytes === null
		? {}
		: parseAnchorGuards(JSON.parse(bytes.toString("utf8")));
}

const replayLib = () => require("./census-replay.mts");

/**
 * @param {Record<string, { payloads?: unknown }>} guards
 * @returns {EntriesOf}
 */
const entriesIn = (guards) => (rel) =>
	guards[rel]?.payloads === undefined
		? []
		: replayLib().entryProgramsOf(guards[rel].payloads);

/** @param {string} file */
const isPathAdmitted = (file) =>
	isProgramPath(file) ||
	file === MANIFEST_REL ||
	isUnder(file, [SCRIPTS_DIR, RULES_DIR]);

/** @param {string} text */
const hasCensusLine = (text) => hasLine(text, "Census", "\\S");

/**
 * @param {string} root
 * @param {number} n
 * @param {Pick<CensusReadOpts, "ceiling"> & { since: string }} opts
 * @returns {CensusExpiry}
 */
function readCensusExpiry(root, n, opts) {
	if (Number.isNaN(Date.parse(opts.since)))
		throw new Error(
			`#${n} gives no creation time to bound its commit walk (${opts.since || "none"})`,
		);
	const bytes = readAt(
		readSnapshot(root, "HEAD", { ...opts, disk: false }),
		SURFACE_ANCHORS,
	);
	if (bytes === null) return nothingExpired();
	const raw = JSON.parse(bytes.toString("utf8"));
	return readExpiryByTicket(
		root,
		{ guards: parseAnchorGuards(raw), reads: parseReachReads(raw) },
		n,
		opts,
	);
}

const REACH_READS = "reachReads";

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseReachReads(raw) {
	const reads = asObject(raw)?.[REACH_READS] ?? [];
	if (!isStrings(reads))
		throw new Error(
			`${SURFACE_ANCHORS}'s ${REACH_READS} is not a list of paths`,
		);
	return reads;
}

/**
 * @param {unknown} raw
 * @returns {Record<string, AnchorRow>}
 */
function parseAnchorGuards(raw) {
	const anchors = asObject(raw);
	if (anchors === null)
		throw new Error(`${SURFACE_ANCHORS} is not a JSON object`);
	const guards = asObject(anchors.guards ?? {});
	if (guards === null)
		throw new Error(`${SURFACE_ANCHORS}'s guards is not a JSON object`);
	/** @type {Record<string, AnchorRow>} */
	const out = {};
	for (const [rel, value] of Object.entries(guards)) {
		const row = asObject(value);
		const digest = row?.digest;
		if (typeof digest !== "string")
			throw new Error(`${SURFACE_ANCHORS} gives ${rel} no digest`);
		out[rel] = {
			digest,
			verdictKey: JSON.stringify([row?.verdict, row?.selfSufficient]),
			payloads: row?.payloads,
		};
	}
	return out;
}

/** @param {ReadsDrift} drift */
const buildDriftList = ({ added, dropped }) =>
	[...added.map((rel) => `+${rel}`), ...dropped.map((rel) => `-${rel}`)].join(
		", ",
	);

const CENSUS_SCRIPT = "check-instruction-surface.js";

/**
 * @param {number} n
 * @param {string[]} unanchored
 */
function buildUnanchoredPart(n, unanchored) {
	const censusScript = scriptPath(CENSUS_SCRIPT);
	const one = unanchored.length === 1;
	return `#${n}'s commits changed what ${unanchored.length} guard${one ? "" : "s"} the instruction-surface census measured print${one ? "s" : ""}, and ${one ? "its row is" : "their rows are"} not re-anchored:\n${unanchored.map((r) => `  ${r}`).join("\n")}\nRe-measure each (node ${censusScript} --touched-by <its commit> says how), then  node ${censusScript} --rebaseline --only ${unanchored.join(",")}  and commit ${SURFACE_ANCHORS}.`;
}

/**
 * @param {number} n
 * @param {({ rel: string } & MovedAt)[]} moved
 */
function buildMovedPart(n, moved) {
	const one = moved.length === 1;
	return `#${n}'s commits changed what ${moved.length} census row${one ? "'s" : "s'"} payloads print through a file the digest leaves out, and ${one ? "its verdict was" : "their verdicts were"} not rewritten since:\n${moved.map(({ rel, sha, payloads }) => `  ${rel}: ${payloads.join(", ")} at ${sha.slice(0, SHORT_SHA)}`).join("\n")}\nCheck each new output is the one meant (node ${scriptPath(CENSUS_SCRIPT)} --touched-by <its commit> prints it), then rewrite the row's verdict in ${SURFACE_ANCHORS} from it and commit ${SURFACE_ANCHORS}. Its digest did not move, so no re-anchor is owed.`;
}

/** @param {string} anchors */
const buildReachReadsRemedy = (anchors) =>
	`No verdict rests on that record: refresh it with  node ${scriptPath(CENSUS_SCRIPT)} --rebaseline --only ${REACH_READS}  and commit ${anchors}.`;

/** @param {ReadsDrift} drift */
const buildReadsPart = (drift) =>
	`The files outside scripts/ that measured guards read at HEAD differ from the ${REACH_READS} ${SURFACE_ANCHORS} records (${buildDriftList(drift)}), so --touched-by skips a commit touching only an unrecorded one. ${buildReachReadsRemedy(SURFACE_ANCHORS)}`;

/**
 * @param {number} n
 * @param {CensusExpiry} expiry
 * @returns {string}
 */
function censusRefusal(n, { rows, reads }) {
	const unanchored = rows.filter((r) => !r.moved).map(({ rel }) => rel);
	const moved = rows.flatMap(({ rel, moved: at }) =>
		at ? [{ rel, ...at }] : [],
	);
	const parts = [
		...(unanchored.length > 0 ? [buildUnanchoredPart(n, unanchored)] : []),
		...(moved.length > 0 ? [buildMovedPart(n, moved)] : []),
		...(reads === null ? [] : [buildReadsPart(reads)]),
	];
	if (parts.length === 0) return "";
	const left = rows.length + (reads === null ? 0 : 1);
	return `${parts.join("\n")} Or, leaving ${left === 1 ? "it" : "them"} for another ticket, add "**Census:** <why left, and which ticket owns it>" to the comment.`;
}

module.exports = {
	DIGEST_HEX_LENGTH,
	DigestUnavailable,
	GIT_MAX_BUFFER,
	REACH_READS,
	parseReachReads,
	readReachReads,
	reachReadsDrift,
	buildDriftList,
	buildReachReadsRemedy,
	censusRefusal,
	prefetchAcross,
	prefetchReach,
	readAt,
	readManifestAt,
	readSnapshot,
	digestAt,
	readCensusExpiry,
	entriesIn,
	guardsChangedBy,
	hasCensusLine,
};
