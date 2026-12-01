// #6226
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { ignoreFailure } = require("./caught.js");
const { gitCommonDir } = require("./git.js");
const { asObject } = require("./json-shape.mts");

// guess, #6226
const ENTRY_LIMIT = 32;

const ENTRY_EXT = ".json";

/**
 * @typedef {{ outcome: import("./check").Outcome, summary: string,
 *   envelope: Record<string, unknown> }} Side
 */

/** @returns {string | null} */
function baselineCacheDir() {
	const common = gitCommonDir(process.cwd());
	return common && path.join(common, "workflow-core", "baseline-cache");
}

/** @param {unknown} parts */
const entryName = (parts) =>
	crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex") +
	ENTRY_EXT;

/**
 * @param {string} dir
 * @param {unknown} parts
 * @param {(v: unknown) => v is import("./check").Outcome} isOutcome
 * @returns {Side | undefined}
 */
function readEntry(dir, parts, isOutcome) {
	let raw;
	try {
		raw = JSON.parse(fs.readFileSync(path.join(dir, entryName(parts)), "utf8"));
	} catch {
		return;
	}
	const entry = asObject(raw);
	const envelope = asObject(entry?.envelope);
	if (
		!entry ||
		!envelope ||
		JSON.stringify(entry.key) !== JSON.stringify(parts) ||
		!isOutcome(entry.outcome) ||
		typeof entry.summary !== "string"
	)
		return;
	return { outcome: entry.outcome, summary: entry.summary, envelope };
}

/**
 * @param {string} dir
 * @param {unknown} parts
 * @param {Side} side
 */
function writeEntry(dir, parts, side) {
	ignoreFailure(() => {
		writeFileAtomic(
			path.join(dir, entryName(parts)),
			JSON.stringify({ key: parts, ...side }),
			{ mkdir: true },
		);
		evictOldest(dir);
	});
}

/** @param {string} dir */
function evictOldest(dir) {
	const entries = fs
		.readdirSync(dir)
		.filter((n) => n.endsWith(ENTRY_EXT))
		.flatMap((n) => {
			const file = path.join(dir, n);
			try {
				return [{ file, mtimeMs: fs.statSync(file).mtimeMs }];
			} catch {
				return [];
			}
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	for (const { file } of entries.slice(ENTRY_LIMIT))
		ignoreFailure(() => fs.rmSync(file, { force: true }));
}

/**
 * @param {unknown} parts
 * @param {(v: unknown) => v is import("./check").Outcome} isOutcome
 * @param {() => Side} read
 * @returns {Side}
 */
function cachedBaseline(parts, isOutcome, read) {
	const dir = baselineCacheDir();
	if (dir === null) return read();
	const hit = readEntry(dir, parts, isOutcome);
	if (hit) return hit;
	const side = read();
	if (side.outcome !== "BROKEN" && side.outcome !== "SKIP")
		writeEntry(dir, parts, side);
	return side;
}

module.exports = { ENTRY_LIMIT, baselineCacheDir, cachedBaseline };
