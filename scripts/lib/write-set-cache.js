const crypto = require("node:crypto");
const { MARKERS_REL } = require("./marker-root.js");
const fs = require("node:fs");
const nodePath = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { requiredGroup } = require("./regex-group.mts");
const { caught, ignoreFailure } = require("./caught.js");
const {
	asObject,
	isOptionalStringOrNull,
	isStrings,
	stringOrEmpty,
	stringOrNull,
} = require("./json-shape.mts");

/**
 * @typedef {{issue: number, bodyHash: string, derivedAt: string,
 *   writeSet: string[], trackedAtDerive: string[], gist: string|null}} EntryBase
 * @typedef {EntryBase & {provisional: false, sizeBand: string|null}} BandReadEntry
 * @typedef {EntryBase & {provisional: true, predictedSize: string|null,
 *   predictKey: string}} ProvisionalEntry
 * @typedef {BandReadEntry | ProvisionalEntry} Entry
 * @typedef {{issue: number, bodyHash: string, derivedAt?: string,
 *   writeSet?: string[], trackedAtDerive?: string[], gist?: string|null}} EntryInputBase
 * @typedef {EntryInputBase & {provisional?: false, sizeBand?: string|null}} BandReadInput
 * @typedef {EntryInputBase & {provisional: true, predictedSize?: string|null,
 *   predictKey: string}} ProvisionalInput
 * @typedef {BandReadInput | ProvisionalInput} EntryInput
 * @typedef {Entry & {number: number, unrevalidated: boolean}} WarmEntry
 * @typedef {{number: number, body?: string|null}} IssueRef
 * @typedef {{ok: true, files: string[]} | {ok: false, error: string}} Tracked
 * @typedef {{state: "cold", entry: null, unrevalidated?: undefined,
 *     promotable?: undefined, gonePaths?: undefined}
 *   | {state: "body-changed", entry: Entry, unrevalidated?: undefined,
 *     promotable?: undefined, gonePaths?: undefined}
 *   | {state: "hit", entry: Entry, unrevalidated?: boolean,
 *     promotable?: string[], gonePaths?: undefined}
 *   | {state: "path-gone", entry: Entry, gonePaths: string[],
 *     unrevalidated?: undefined, promotable?: undefined}} Lookup
 */

const CACHE_SUBDIR = nodePath.join(MARKERS_REL, ".pick-next", "write-sets");

/** @param {string} root */
const cacheDir = (root) => nodePath.join(root, CACHE_SUBDIR);
/**
 * @param {string} root
 * @param {number|string} n
 */
const entryPath = (root, n) =>
	nodePath.join(cacheDir(root), `${Number(n)}.json`);

/** @param {string|null|undefined} body */
const normaliseBody = (body) =>
	String(body ?? "").replace(
		/^([^\S\n\r\u2028\u2029]*[-*]\s*)\[[xX]\]/gm,
		"$1[ ]",
	);

/** @param {string|null|undefined} body */
// lucmoseley/mantahostels#385
const bodyHash = (body) =>
	crypto.createHash("sha256").update(normaliseBody(body)).digest("hex");

const PREDICTED_SIZES = ["small", "medium", "large"];

/** @param {unknown} v @returns {string|null|undefined} */
function predictedSizeOf(v) {
	if (v === undefined || v === null) return null;
	return typeof v === "string" && PREDICTED_SIZES.includes(v) ? v : undefined;
}

/**
 * @param {EntryBase} base
 * @param {Record<string, unknown>} e
 * @returns {ProvisionalEntry|null}
 */
function parseProvisional(base, e) {
	const predictedSize = predictedSizeOf(e.predictedSize);
	if (typeof e.predictKey !== "string" || predictedSize === undefined)
		return null;
	return {
		...base,
		provisional: true,
		predictedSize,
		predictKey: e.predictKey,
	};
}

/**
 * @param {EntryBase} base
 * @param {Record<string, unknown>} e
 * @returns {BandReadEntry|null}
 */
function parseBandRead(base, e) {
	// workflow-core#1494
	const band = e.sizeBand === undefined ? e.size : e.sizeBand;
	if (!isOptionalStringOrNull(band)) return null;
	return { ...base, provisional: false, sizeBand: stringOrNull(band) };
}

/**
 * @param {unknown} value
 * @param {number} issue
 * @returns {Entry|null}
 */
function parseEntry(value, issue) {
	const e = asObject(value);
	if (
		e === null ||
		e.issue !== issue ||
		typeof e.bodyHash !== "string" ||
		e.bodyHash === "" ||
		!isStrings(e.writeSet) ||
		!(e.trackedAtDerive === undefined || isStrings(e.trackedAtDerive)) ||
		!(e.provisional === undefined || typeof e.provisional === "boolean") ||
		!isOptionalStringOrNull(e.gist) ||
		!isOptionalStringOrNull(e.derivedAt)
	)
		return null;
	const base = {
		issue,
		bodyHash: e.bodyHash,
		derivedAt: stringOrEmpty(e.derivedAt),
		writeSet: e.writeSet,
		trackedAtDerive: e.trackedAtDerive ?? [],
		gist: stringOrNull(e.gist),
	};
	return e.provisional === true
		? parseProvisional(base, e)
		: parseBandRead(base, e);
}

/** @param {string} root @param {number|string} n @returns {Entry|null} */
function readEntry(root, n) {
	let raw;
	try {
		raw = fs.readFileSync(entryPath(root, n), "utf8");
	} catch {
		return null;
	}
	try {
		return parseEntry(JSON.parse(raw), Number(n));
	} catch {
		return null;
	}
}

/**
 * @template T
 * @typedef {{ok: true, path: string, entry: T} | {ok: false, error: string}} Written
 */

/**
 * @overload
 * @param {string} root
 * @param {ProvisionalInput} input
 * @returns {Written<ProvisionalEntry>}
 */
/**
 * @overload
 * @param {string} root
 * @param {BandReadInput} input
 * @returns {Written<BandReadEntry>}
 */
/**
 * @overload
 * @param {string} root
 * @param {EntryInput} input
 * @returns {Written<Entry>}
 */
/**
 * @param {string} root
 * @param {EntryInput} input
 * @returns {Written<Entry>}
 */
function writeEntry(root, input) {
	const base = {
		issue: Number(input.issue),
		bodyHash: String(input.bodyHash),
		derivedAt: input.derivedAt ?? new Date().toISOString(),
		writeSet: input.writeSet ?? [],
		trackedAtDerive: input.trackedAtDerive ?? [],
		gist: input.gist ?? null,
	};
	/** @type {Entry} */
	const entry =
		input.provisional === true
			? {
					...base,
					provisional: true,
					predictedSize: predictedSizeOf(input.predictedSize) ?? null,
					predictKey: input.predictKey,
				}
			: { ...base, provisional: false, sizeBand: input.sizeBand ?? null };
	try {
		const target = entryPath(root, entry.issue);
		writeFileAtomic(target, JSON.stringify(entry), { mkdir: true });
		return { ok: true, path: target, entry };
	} catch (e) {
		return { ok: false, error: String(caught(e).message || e) };
	}
}

/**
 * @param {string} root @param {number} n
 * @returns {{ok: true} | {ok: false, error: string}}
 */
function removeEntry(root, n) {
	try {
		fs.rmSync(entryPath(root, n), { force: true });
		return { ok: true };
	} catch (e) {
		return { ok: false, error: String(caught(e).message || e) };
	}
}

/**
 * @param {string} root
 * @param {IssueRef} issue
 * @param {Tracked|null|undefined} tracked
 * @returns {Lookup}
 */
function lookup(root, issue, tracked) {
	const entry = readEntry(root, issue.number);
	if (!entry) return { state: "cold", entry: null };
	if (entry.bodyHash !== bodyHash(issue.body))
		return { state: "body-changed", entry };

	const wasTracked = entry.trackedAtDerive;
	if (!tracked?.ok)
		return wasTracked.length > 0
			? { state: "hit", entry, unrevalidated: true }
			: { state: "hit", entry };
	const gonePaths = wasTracked.filter((p) => !tracked.files.includes(p));
	if (gonePaths.length > 0) return { state: "path-gone", entry, gonePaths };
	const promotable = entry.writeSet.filter(
		(p) => !wasTracked.includes(p) && tracked.files.includes(p),
	);
	return promotable.length > 0
		? { state: "hit", entry, promotable }
		: { state: "hit", entry };
}

/**
 * @param {string} root
 * @param {Entry} entry
 * @param {string[]} promotable
 * @returns {Entry}
 */
function promoteTracked(root, entry, promotable) {
	if (readEntry(root, entry.issue)?.bodyHash !== entry.bodyHash) return entry;
	const trackedAtDerive = [...entry.trackedAtDerive, ...promotable];
	return writeEntry(root, { ...entry, trackedAtDerive }).ok
		? { ...entry, trackedAtDerive }
		: entry;
}

/**
 * @param {string} root
 * @param {IssueRef[]} issues
 * @param {Tracked|null|undefined} tracked
 */
function lookupAll(root, issues, tracked) {
	/** @type {WarmEntry[]} */
	const warm = [];
	/** @type {{number: number, state: string, bodyHash: string,
	 *   gonePaths: string[]|null}[]} */
	const cold = [];
	for (const i of issues) {
		/** @type {Lookup} */
		let r;
		try {
			r = lookup(root, i, tracked);
		} catch {
			r = { state: "cold", entry: null };
		}
		if (r.state === "hit") {
			const entry = r.promotable
				? promoteTracked(root, r.entry, r.promotable)
				: r.entry;
			warm.push({
				number: i.number,
				...entry,
				unrevalidated: r.unrevalidated === true,
			});
		} else
			cold.push({
				number: i.number,
				state: r.state,
				bodyHash: bodyHash(i.body),
				gonePaths: r.gonePaths ?? null,
			});
	}
	return { warm, cold };
}

/** @param {string} root @param {number[]|null|undefined} openNumbers */
function prune(root, openNumbers) {
	if (!openNumbers || openNumbers.length === 0)
		return { ok: true, removed: [] };
	const open = new Set(openNumbers.map(Number));
	let names;
	try {
		names = fs.readdirSync(cacheDir(root));
	} catch {
		return { ok: true, removed: [] };
	}
	/** @type {number[]} */
	const removed = [];
	for (const name of names) {
		if (name.endsWith(".tmp")) {
			ignoreFailure(() => fs.rmSync(nodePath.join(cacheDir(root), name)));
			continue;
		}
		const m = /^(\d+)\.json$/.exec(name);
		if (!m || open.has(Number(m[1]))) continue;
		ignoreFailure(() => {
			fs.rmSync(nodePath.join(cacheDir(root), name));
			removed.push(Number(m[1]));
		});
	}
	return { ok: true, removed: removed.sort((a, b) => a - b) };
}

const ENTRY_FILE = /^(\d+)\.json$/;

/** @param {string} root @param {string|null|undefined} since */
function countDerivedSince(root, since) {
	const from = Date.parse(since ?? "");
	if (!Number.isFinite(from)) return { ok: false, count: null };
	let names;
	try {
		names = fs.readdirSync(cacheDir(root));
	} catch {
		return { ok: true, count: 0 };
	}
	let count = 0;
	for (const name of names) {
		const m = ENTRY_FILE.exec(name);
		if (!m) continue;
		const entry = readEntry(root, requiredGroup(m, 1, ENTRY_FILE));
		if (entry?.provisional) continue;
		const at = Date.parse(entry?.derivedAt ?? "");
		if (Number.isFinite(at) && at > from) count += 1;
	}
	return { ok: true, count };
}

module.exports = {
	CACHE_SUBDIR,
	bodyHash,
	cacheDir,
	readEntry,
	removeEntry,
	writeEntry,
	lookupAll,
	prune,
	countDerivedSince,
};
