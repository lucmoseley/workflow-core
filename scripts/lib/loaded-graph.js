const fs = require("node:fs");
const path = require("node:path");
const { relativeUnder } = require("./is-under.mts");

const STATIC_IMPORT = /\b(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g;

/**
 * @param {string} file
 * @param {string} source
 * @returns {string[]}
 */
function esmImports(file, source) {
	if (!file.endsWith(".mts")) return [];
	return [...source.matchAll(STATIC_IMPORT)].flatMap(([, spec]) =>
		spec
			? [path.resolve(path.dirname(file), spec)].filter(
					(p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true,
				)
			: [],
	);
}

/**
 * @param {string[]} entries
 * @param {string} root
 * @returns {Map<string, string>}
 */
function loadedSources(entries, root) {
	/** @type {Map<string, string>} */
	const loaded = new Map();
	/** @param {string} file */
	const walk = (file) => {
		const rel = relativeUnder(root, file);
		if (!rel || loaded.has(rel) || rel.includes("node_modules")) return;
		const source = fs.readFileSync(file, "utf8");
		loaded.set(rel, source);
		for (const child of require.cache[file]?.children ?? [])
			walk(child.filename);
		for (const imported of esmImports(file, source)) walk(imported);
	};
	for (const entry of entries) if (require.cache[entry]) walk(entry);
	return loaded;
}

module.exports = { loadedSources };
