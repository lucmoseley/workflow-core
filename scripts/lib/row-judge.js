const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseJsonl } = require("./jsonl.js");

/**
 * @typedef {import("./row-measure.js").Judged} Judged
 * @typedef {import("./row-measure.js").Kept} Kept
 */

/**
 * @param {string} dir
 * @returns {string[]}
 */
const filesUnder = (dir) =>
	fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => path.join(e.parentPath, e.name));

/**
 * @param {string} text
 * @returns {string[]}
 */
const cachingFiles = (text) =>
	parseJsonl(text)
		.rows.flatMap((line) => (Array.isArray(line.files) ? line.files : []))
		.filter(
			(row) =>
				typeof row?.file === "string" &&
				row.outcome === "pass" &&
				row.voiding !== true,
		)
		.map((row) => row.file);

/**
 * @param {string} storeRoot
 * @returns {Set<string>}
 */
const readCachingRows = (storeRoot) =>
	new Set(
		filesUnder(storeRoot).flatMap((f) =>
			cachingFiles(fs.readFileSync(f, "utf8")),
		),
	);

/** @param {string} lib */
function buildJudge(lib) {
	const { readAudits } = require(path.join(lib, "read-audit.js"));
	const { record } = require(path.join(lib, "pass-store.js"));
	const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-row-store-"));
	/** @type {Judged} */
	const judged = {
		rows: new Set(),
		audited: new Set(),
		doubts: new Map(),
		said: [],
	};
	const err = { write: (/** @type {string} */ s) => judged.said.push(s) };
	return {
		/** @param {Kept} kept */
		add({ dir, run }) {
			const { keptMark: _, ...recorded } = run;
			/** @type {Map<string, {doubt?: string}>} */
			const audits = readAudits(dir, run.root);
			for (const [f, a] of audits) {
				judged.audited.add(f);
				if (typeof a.doubt === "string") judged.doubts.set(f, a.doubt);
			}
			record({ ...recorded, audits }, { storeRoot, err, rowless: false });
		},
		/** @returns {Judged} */
		read: () => ({ ...judged, rows: readCachingRows(storeRoot) }),
		dispose: () => fs.rmSync(storeRoot, { recursive: true, force: true }),
	};
}

module.exports = { buildJudge };
