const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { isAside, writeFileAtomic } = require("./atomic-write.js");
const { storeConfigDir } = require("./arbiter-core.js");
const { sleepSync } = require("./sleep-sync.mts");
const { caught, ignoreFailure } = require("./caught.js");
const { budgetMs } = require("./hook-deadline.js");
const { envNumber } = require("./env-number.mts");
const { asObject } = require("./json-shape.mts");

/** @typedef {{raw: string, at: number}} Hit */

/** @param {string} key */
const keyOf = (key) =>
	crypto.createHash("sha1").update(String(key)).digest("hex").slice(0, 12);

/** @param {string} key */
const cachePath = (key) =>
	path.join(storeConfigDir(), `wfc-oracle-cache-${keyOf(key)}.json`);

/** @param {string} key */
const lockPath = (key) =>
	path.join(storeConfigDir(), `wfc-oracle-cache-${keyOf(key)}.lock`);

// guess, workflow-core#3561
const ttlMs = () => envNumber("WFC_ORACLE_CACHE_TTL_MS", 30_000);

// measured 2.75 s warm spawn at lucmoseley/mantahostels#1921, 0.78-1.21 s at workflow-core#1446
const waitMs = () => envNumber("WFC_ORACLE_CACHE_WAIT_MS", 4000);

// guess, lucmoseley/mantahostels#1920
const lockStaleMs = () => envNumber("WFC_ORACLE_CACHE_LOCK_STALE_MS", 60_000);

// guess, lucmoseley/mantahostels#1924
const pollMs = () => envNumber("WFC_ORACLE_CACHE_POLL_MS", 100);

const isDisabled = () => process.env.WFC_ORACLE_CACHE === "0";

/**
 * @param {number} ms
 * @returns {boolean}
 */
function trySleep(ms) {
	try {
		sleepSync(ms);
		return true;
	} catch {
		return false;
	}
}

/**
 * @param {string} key
 * @param {number} [minAt]
 * @param {number} [maxAgeMs]
 * @returns {Hit|null}
 */
function readFresh(key, minAt, maxAgeMs) {
	const rec = freshRecord(key, minAt, maxAgeMs);
	return typeof rec?.raw === "string" ? { raw: rec.raw, at: rec.at } : null;
}

/**
 * @param {string} key
 * @returns {string|null}
 */
function readRefusal(key) {
	const rec = freshRecord(key);
	return typeof rec?.why === "string" ? rec.why : null;
}

/**
 * @param {string} key
 * @param {number} [minAt]
 * @param {number} [maxAgeMs]
 * @returns {RawCacheRecord | null}
 */
function freshRecord(key, minAt, maxAgeMs = ttlMs()) {
	const rec = readRecord(key);
	if (!rec) return null;
	const age = Date.now() - rec.at;
	if (age < 0 || age > maxAgeMs) return null;
	if (minAt !== undefined && rec.at < minAt) return null;
	return rec;
}

/** @typedef {{raw?: unknown, why?: unknown, rawAt?: unknown, at: number}} RawCacheRecord */

/**
 * @param {string} key
 * @returns {RawCacheRecord | null}
 */
function readRecord(key) {
	if (isDisabled()) return null;
	try {
		const rec = asObject(JSON.parse(fs.readFileSync(cachePath(key), "utf8")));
		if (!rec) return null;
		const at = Number(rec.at);
		return Number.isFinite(at) ? { ...rec, at } : null;
	} catch {
		return null;
	}
}

/**
 * @param {RawCacheRecord | null} rec
 * @returns {number | null}
 */
function lastRawAt(rec) {
	if (!rec) return null;
	if (typeof rec.raw === "string") return rec.at;
	const { rawAt } = rec;
	return typeof rawAt === "number" && Number.isFinite(rawAt) ? rawAt : null;
}

/**
 * @param {string} key
 * @returns {number | null}
 */
function readLastRawAt(key) {
	return lastRawAt(readRecord(key));
}

/**
 * @param {string} key
 * @param {string} raw
 */
function write(key, raw) {
	publish(key, { raw });
}

/**
 * @param {string} key
 * @param {string} why
 * @returns {number | null}
 */
function writeRefusal(key, why) {
	const rawAt = lastRawAt(readRecord(key));
	publish(key, rawAt === null ? { why } : { why, rawAt });
	return rawAt;
}

/**
 * @param {string} key
 * @param {{raw: string} | {why: string, rawAt?: number}} fields
 */
function publish(key, fields) {
	if (isDisabled()) return;
	ignoreFailure(() => {
		writeFileAtomic(
			cachePath(key),
			JSON.stringify({ at: Date.now(), ...fields }),
			{ mkdir: true },
		);
		sweep();
	});
}

// guess, lucmoseley/mantahostels#1924
const keepMs = () => envNumber("WFC_ORACLE_CACHE_KEEP_MS", 300_000);

/** @param {string} name */
function isCacheFile(name) {
	const aside = isAside(name);
	return (
		(aside ? name.slice(1) : name).startsWith("wfc-oracle-cache-") &&
		(aside || name.endsWith(".json"))
	);
}

function sweep() {
	ignoreFailure(() => {
		const dir = storeConfigDir();
		const cutoff = Date.now() - keepMs();
		for (const name of fs.readdirSync(dir)) {
			if (!isCacheFile(name)) continue;
			const full = path.join(dir, name);
			if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
		}
	});
}

/**
 * @param {string} key
 * @returns {boolean}
 */
function acquire(key) {
	if (isDisabled()) return true;
	try {
		fs.mkdirSync(storeConfigDir(), { recursive: true });
	} catch {
		return true;
	}
	try {
		fs.mkdirSync(lockPath(key));
		return true;
	} catch (e) {
		if (caught(e).code !== "EEXIST") return true;
		if (!breakIfStale(key)) return false;
		try {
			fs.mkdirSync(lockPath(key));
			return true;
		} catch {
			return false;
		}
	}
}

/**
 * @param {string} key
 * @returns {boolean}
 */
function breakIfStale(key) {
	try {
		const age = Date.now() - fs.statSync(lockPath(key)).mtimeMs;
		if (age <= lockStaleMs()) return false;
		fs.rmSync(lockPath(key), { recursive: true, force: true });
		return true;
	} catch {
		return false;
	}
}

/** @param {string} key */
function release(key) {
	if (isDisabled()) return;
	ignoreFailure(() =>
		fs.rmSync(lockPath(key), { recursive: true, force: true }),
	);
}

/**
 * @param {string} key
 * @param {{ sleep?: (ms: number) => boolean }} [deps]
 * @returns {Hit|null}
 */
function waitForLeader(key, { sleep = trySleep } = {}) {
	if (isDisabled()) return null;
	const began = Date.now();
	const deadline = began + budgetMs(waitMs(), began);
	const step = pollMs();
	while (Date.now() < deadline) {
		if (!sleep(step)) return null;
		const hit = readFresh(key, began);
		if (hit !== null) return hit;
		if (!isHeldByAnother(key)) return null;
	}
	return null;
}

/**
 * @param {string} key
 * @returns {boolean}
 */
function isHeldByAnother(key) {
	try {
		return fs.existsSync(lockPath(key));
	} catch {
		return false;
	}
}

module.exports = {
	readFresh,
	readRefusal,
	readLastRawAt,
	write,
	writeRefusal,
	acquire,
	release,
	waitForLeader,
};
