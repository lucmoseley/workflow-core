const path = require("node:path");
const { readJson } = require("./file-read.js");
const { hostRoot } = require("./host-root");
const { asObject } = require("./json-shape.mts");

/**
 * @param {import("./check").Ctx} ctx
 * @param {{ file: string, keyedBy: string, entryFault: (key: string, entry: unknown) => string | null }} spec
 * @returns {Record<string, unknown>}
 */
function loadSettledFile(ctx, { file, keyedBy, entryFault }) {
	const got = readJson(path.join(hostRoot(), file));
	if (got.state === "absent") return {};
	if (got.state === "unreadable")
		return ctx.broken(
			`${file} unparseable — ${got.message}. Fix its JSON, or delete it to accept nothing.`,
		);
	const settled = asObject(got.data);
	if (settled === null)
		return ctx.broken(`${file} malformed — not an object keyed by ${keyedBy}`);
	for (const [key, entry] of Object.entries(settled)) {
		const fault = entryFault(key, entry);
		if (fault) ctx.broken(`${file} malformed — ${fault}`);
	}
	return settled;
}

module.exports = { loadSettledFile };
