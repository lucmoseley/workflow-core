const fs = require("node:fs");
const { relativeUnder } = require("./is-under.mts");

/**
 * @param {string[]} entries
 * @param {string} root
 * @returns {Map<string, string>}
 */
function loadedSources(entries, root) {
	/** @type {Map<string, string>} */
	const loaded = new Map();
	/** @param {NodeJS.Module | undefined} mod */
	const walk = (mod) => {
		const rel = mod && relativeUnder(root, mod.filename);
		if (!mod || !rel || loaded.has(rel) || rel.includes("node_modules")) return;
		loaded.set(rel, fs.readFileSync(mod.filename, "utf8"));
		for (const child of mod.children) walk(child);
	};
	for (const entry of entries) walk(require.cache[entry]);
	return loaded;
}

module.exports = { loadedSources };
