const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { now } = require("./clock.js");
const { readText } = require("./file-read.js");
const { hostRoot } = require("./host-root.js");
const { parseJsonl } = require("./jsonl.js");
const { fromEnv } = require("./session-id.js");

/**
 * @typedef {Record<string, unknown>} Row
 * @typedef {object} ShadowLog
 * @property {string} file
 * @property {(row: Row) => string[]} keysOf
 * @property {(why: string) => void} say
 */

/**
 * @param {string} root
 * @param {ShadowLog} log
 * @param {(seen: ReadonlySet<string>) => Row[]} buildUnseen
 */
function appendShadowRows(root, { file: name, keysOf, say }, buildUnseen) {
	try {
		const { stateDirFor } = require("./arbiter-core.js");
		const host = hostRoot(root);
		const file = path.join(stateDirFor(host), name);
		const had = readText(file);
		const logged = had.state === "read" ? parseJsonl(had.data).rows : [];
		const rows = buildUnseen(new Set(logged.flatMap(keysOf)));
		if (rows.length === 0) return;
		const stamp = {
			repo: path.basename(host),
			session: fromEnv(),
			at: new Date(now()).toISOString(),
		};
		const lines = rows.map(
			(row) => `${JSON.stringify({ ...row, ...stamp })}\n`,
		);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, lines.join(""));
	} catch (e) {
		say(`shadow row not written (${caught(e).message}).`);
	}
}

module.exports = { appendShadowRows };
