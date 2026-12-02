#!/usr/bin/env node

const fs = require("node:fs");
const lib = require("./in-process-esm-lib.mts");
const registry = require("./in-process-esm-registry.js");

/** @param {NodeJS.Module | undefined} root @returns {string[]} */
function missingFiles(root) {
	if (!root) return ["<the probe's own module>"];
	const seen = new Set();
	const missing = [];
	const pending = [root];
	for (let mod = pending.pop(); mod; mod = pending.pop()) {
		if (seen.has(mod)) continue;
		seen.add(mod);
		if (!fs.existsSync(mod.filename)) missing.push(mod.filename);
		pending.push(...mod.children);
	}
	return missing;
}

fs.writeSync(
	1,
	`${JSON.stringify({
		agree: registry.owns(lib.make()),
		count: lib.count(),
		resolves: fs.existsSync(require.resolve("./in-process-esm-lib.mts")),
		keys: Object.keys(require.cache).every(fs.existsSync),
		missingFiles: missingFiles(require.cache[__filename]),
	})}\n`,
);
