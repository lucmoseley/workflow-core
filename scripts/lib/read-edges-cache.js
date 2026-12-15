const crypto = require("node:crypto");
const { entryAt } = require("./list-entry.mts");
const fs = require("node:fs");
const path = require("node:path");
const { pidAlive } = require("./arbiter-proc.js");
const { sweepDeadAsides, writeFileAtomic } = require("./atomic-write.js");
const { caught } = require("./caught.js");
const { readText } = require("./file-read.js");
const { listSpec, newFrame } = require("./derive-ledger.js");
const { GIT_TIMEOUT_MS, gitCommonDir } = require("./git.js");
const { loadedSources } = require("./loaded-graph.js");
const { coreRoot } = require("./script-path.js");

const FORMAT = 1;

// guess, #6740: one version file per deriver code change; four cover worktrees on neighbouring bases
const KEPT_VERSIONS = 4;

/**
 * @typedef {import("./derive-ledger.js").ListFilter} ListFilter
 * @typedef {string | 0 | 1} PathState
 * @typedef {{ found: string[], depths: [string, number][], reads: string[],
 *   checks: string[], warnings: string[], lists: [string, string][] }} Entry
 * @typedef {{ found: number[], depths: [number, number][], reads: number[],
 *   checks: number[], warnings: string[], lists: [string, string][] }} Row
 */

/** @param {string} text */
const sha1 = (text) => crypto.createHash("sha1").update(text).digest("hex");

/** @param {string} content */
const blobSha = (content) =>
	sha1(`blob ${Buffer.byteLength(content, "utf8")}\0${content}`);

/** @type {string | undefined} */
let version;

/** @returns {string} */
function codeVersion() {
	if (version !== undefined) return version;
	const loaded = loadedSources(
		[__filename, require.resolve("./test-read-edges.js")],
		coreRoot(),
	);
	if (
		!loaded.has(
			path.relative(coreRoot(), require.resolve("./test-read-edges.js")),
		)
	)
		throw new Error("derive cache: the deriver's module graph is not loaded");
	const hash = crypto.createHash("sha1").update(`format ${FORMAT}\n`);
	for (const [rel, source] of [...loaded].sort(([x], [y]) => (x < y ? -1 : 1)))
		hash.update(`${rel}\0${source}\0`);
	version = hash.digest("hex").slice(0, 16);
	return version;
}

/**
 * @param {string} root
 * @returns {string | null}
 */
function cacheDir(root) {
	const common = gitCommonDir(root, { timeout: GIT_TIMEOUT_MS });
	if (common === null) return null;
	return path.join(path.resolve(root, common), "workflow-core", "read-edges");
}

/** @param {number[]} ids */
const packIds = (ids) => {
	let last = 0;
	return [...ids]
		.sort((x, y) => x - y)
		.map((i) => {
			const step = i - last;
			last = i;
			return step.toString(36);
		})
		.join(",");
};

/** @param {string} packed @returns {number[]} */
const unpackIds = (packed) => {
	if (packed === "") return [];
	let last = 0;
	return packed.split(",").map((step) => {
		last += Number.parseInt(step, 36);
		return last;
	});
};

/** @param {unknown} v @param {string} what @returns {string} */
function asText(v, what) {
	if (typeof v !== "string") throw new Error(`${what} is no string`);
	return v;
}

/** @param {unknown} v @param {string} what @returns {unknown[]} */
function list(v, what) {
	if (!Array.isArray(v)) throw new Error(`${what} is no array`);
	return v;
}

/** @param {unknown} v @returns {PathState} */
function pathState(v) {
	if (v === 0 || v === 1 || typeof v === "string") return v;
	throw new Error(`a path state reads ${JSON.stringify(v)}`);
}

/**
 * @param {unknown} raw
 * @returns {{ paths: string[], states: PathState[], rows: Map<string, Row> }}
 */
function decode(raw) {
	if (typeof raw !== "object" || raw === null)
		throw new Error("no path table or tests map");
	const stored = /** @type {Record<string, unknown>} */ (raw);
	const paths = list(stored.paths, "its path table").map((p) =>
		asText(p, "a path"),
	);
	const states = list(stored.states, "its state table").map(pathState);
	const { tests } = stored;
	if (typeof tests !== "object" || tests === null)
		throw new Error("no tests map");
	if (paths.length !== states.length)
		throw new Error("its path and state tables differ in length");
	/** @param {number} i */
	const known = (i) => {
		if (!(i >= 0 && i < paths.length)) throw new Error(`no path at index ${i}`);
		return i;
	};
	/** @param {unknown} v @param {string} what */
	const ids = (v, what) => unpackIds(asText(v, what)).map(known);
	/** @type {Map<string, Row>} */
	const rows = new Map();
	for (const [t, row] of Object.entries(tests)) {
		const [found, depthIds, depthsAt, reads, checks, warnings, lists] = list(
			row,
			`${t}'s row`,
		);
		const at = asText(depthsAt, `${t}'s depths`)
			.split(",")
			.filter(Boolean)
			.map((d) => {
				const n = Number(d);
				if (!Number.isInteger(n)) throw new Error(`${t}'s depth reads ${d}`);
				return n;
			});
		const depthPaths = ids(depthIds, `${t}'s depth paths`);
		if (depthPaths.length !== at.length)
			throw new Error(`${t}'s depths do not pair with their paths`);
		/** @type {[number, number][]} */
		const depths = depthPaths.flatMap((i, n) => {
			const d = at[n];
			return d === undefined ? [] : [[i, d]];
		});
		rows.set(t, {
			found: ids(found, `${t}'s readers`),
			depths,
			reads: ids(reads, `${t}'s reads`),
			checks: ids(checks, `${t}'s checks`),
			warnings: list(warnings, `${t}'s warnings`).map((w) =>
				asText(w, "a warning"),
			),
			lists: list(lists, `${t}'s listings`).map((l) => {
				const [key, sha] = list(l, "a listing");
				const text = asText(key, "a listing key");
				listSpec(JSON.parse(text));
				return [text, asText(sha, "a listing sha")];
			}),
		});
	}
	return { paths, states, rows };
}

/**
 * @param {Map<string, Entry>} entries
 * @param {(p: string) => PathState} stateOf
 */
function encode(entries, stateOf) {
	const all = new Set();
	for (const e of entries.values()) {
		for (const p of e.found) all.add(p);
		for (const [p] of e.depths) all.add(p);
		for (const p of e.reads) all.add(p);
		for (const p of e.checks) all.add(p);
	}
	const paths = [...all].sort();
	const index = new Map(paths.map((p, i) => [p, i]));
	/** @param {string} p */
	const id = (p) => {
		const i = index.get(p);
		if (i === undefined)
			throw new Error(`derive cache: ${p} is in no path table`);
		return i;
	};
	/** @type {Record<string, unknown[]>} */
	const tests = {};
	for (const [t, e] of entries) {
		const depths = e.depths
			.map(([p, d]) => /** @type {[number, number]} */ ([id(p), d]))
			.sort(([x], [y]) => x - y);
		tests[t] = [
			packIds(e.found.map(id)),
			packIds(depths.map(([i]) => i)),
			depths.map(([, d]) => d).join(","),
			packIds(e.reads.map(id)),
			packIds(e.checks.map(id)),
			e.warnings,
			e.lists,
		];
	}
	return { paths, states: paths.map(stateOf), tests };
}

/**
 * @param {string} file
 * @returns {{ paths: string[], states: PathState[], rows: Map<string, Row>, why: string | null }}
 */
function load(file) {
	const none = { paths: [], states: [], rows: new Map() };
	const got = readText(file);
	if (got.state === "absent")
		return { ...none, why: `no derive cache at ${file} yet` };
	if (got.state === "unreadable")
		return {
			...none,
			why: `the derive cache at ${file} would not read (${got.message})`,
		};
	const text = got.data;
	try {
		return { ...decode(JSON.parse(text)), why: null };
	} catch (err) {
		return {
			...none,
			why: `the derive cache at ${file} would not read (${caught(err).message})`,
		};
	}
}

/** @param {string} dir @param {string} keep */
function prune(dir, keep) {
	sweepDeadAsides(dir, pidAlive);
	const held = fs
		.readdirSync(dir)
		.filter((f) => f.endsWith(".json") && f !== keep)
		.flatMap((f) => {
			const stat = fs.statSync(path.join(dir, f), { throwIfNoEntry: false });
			return stat ? [{ f, at: stat.mtimeMs }] : [];
		})
		.sort((a, b) => b.at - a.at);
	for (const { f } of held.slice(KEPT_VERSIONS - 1))
		fs.rmSync(path.join(dir, f), { force: true });
}

/**
 * @param {string} root
 * @param {{ tracked: Set<string>, read: (p: string) => string,
 *   filterOf: ListFilter, say: (line: string) => void, dir?: string | null | undefined }} ports
 * @returns {{ cache: import("./test-read-edges.js").DeriveCache, save: () => void }}
 */
function openDeriveCache(
	root,
	{ tracked, read, filterOf, say, dir = cacheDir(root) },
) {
	const file = dir && path.join(dir, `${codeVersion()}.json`);
	/** @type {ReturnType<typeof load>} */
	const loaded = file
		? load(file)
		: {
				paths: [],
				states: [],
				rows: new Map(),
				why: `git names no common dir at ${root}`,
			};
	if (loaded.why) say(`${loaded.why}, so this render derives every test`);
	const { paths, states } = loaded;
	/** @type {Map<string, Entry>} */
	const fresh = new Map();
	let changed = loaded.why !== null;

	/** @type {Map<string, string>} */
	const shas = new Map();
	/** @param {string} p */
	const shaOf = (p) => {
		let s = shas.get(p);
		if (s === undefined) {
			s = blobSha(read(p));
			shas.set(p, s);
		}
		return s;
	};
	/** @type {Map<string, string>} */
	const listShas = new Map();
	/** @param {string} key */
	const listShaOf = (key) => {
		let s = listShas.get(key);
		if (s === undefined) {
			s = sha1([...tracked].filter(filterOf(JSON.parse(key))).join("\0"));
			listShas.set(key, s);
		}
		return s;
	};

	/** @param {number} i */
	const pathAt = (i) => entryAt(paths, i, "derive cache path");
	const checked = new Int8Array(paths.length);
	/** @param {number} i */
	const holdsAt = (i) => {
		if (checked[i] === 0) {
			const p = pathAt(i);
			const state = states[i];
			const ok =
				typeof state === "string"
					? tracked.has(p) && shaOf(p) === state
					: tracked.has(p) === (state === 1);
			checked[i] = ok ? 1 : -1;
		}
		return checked[i] === 1;
	};
	/** @param {Row} row */
	const holds = (row) =>
		row.reads.every(holdsAt) &&
		row.checks.every(holdsAt) &&
		row.lists.every(([key, s]) => listShaOf(key) === s);

	/** @type {import("./test-read-edges.js").DeriveCache} */
	const cache = {
		recall(t) {
			const row = loaded.rows.get(t);
			if (row === undefined || !holds(row)) return null;
			const found = row.found.map(pathAt);
			/** @type {[string, number][]} */
			const depths = row.depths.map(([i, d]) => [pathAt(i), d]);
			fresh.set(t, {
				found,
				depths,
				reads: row.reads.map(pathAt),
				checks: row.checks.map(pathAt),
				warnings: row.warnings,
				lists: row.lists,
			});
			return {
				found: new Set(found),
				depths: new Map(depths),
				sites: [],
				frame: { ...newFrame(), warnings: new Set(row.warnings) },
			};
		},
		keep(t, d) {
			changed = true;
			const { files, has, lists, warnings } = d.frame;
			fresh.set(t, {
				found: [...d.found],
				depths: [...d.depths],
				reads: [...files],
				checks: [...has.keys()].filter((p) => !files.has(p)),
				warnings: [...warnings],
				lists: [...lists.keys()].sort().map((k) => [k, listShaOf(k)]),
			});
		},
	};

	/** @type {Set<string>} */
	let readAny = new Set();
	/** @param {string} p @returns {PathState} */
	const stateOf = (p) => {
		if (readAny.has(p)) return shaOf(p);
		return tracked.has(p) ? 1 : 0;
	};

	const save = () => {
		if (!dir || !file) return;
		if (!changed && fresh.size === loaded.rows.size) return;
		readAny = new Set([...fresh.values()].flatMap((e) => e.reads));
		try {
			writeFileAtomic(file, JSON.stringify(encode(fresh, stateOf)), {
				mkdir: true,
			});
		} catch (err) {
			say(
				`the derive cache at ${file} could not be written (${caught(err).message}), so the next render derives every test again`,
			);
			return;
		}
		prune(dir, path.basename(file));
	};

	return { cache, save };
}

module.exports = { openDeriveCache };
