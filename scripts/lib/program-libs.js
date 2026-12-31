// workflow-core#5855

const { isNodePath } = require("./test-kind.mts");

const SIBLING = /^\.\/([^/]+)$/;
const PROGRAM_LIB = /^\.\/lib\/([^/]+)$/;

/** @type {Record<string, string[]>} */
const READ_BY_PATH = {
	"model-table.js": ["model-routing.json"],
};

/**
 * @typedef {{ requires: (rel: string) => string[], exists: (rel: string) => boolean }} ScriptsDir
 */

/**
 * @param {string} program
 * @param {ScriptsDir} dir
 * @returns {string[]}
 */
function programLibs(program, dir) {
	/** @param {RegExp} pattern @param {string} rel */
	const libsNamed = (pattern, rel) =>
		dir
			.requires(rel)
			.flatMap((req) => {
				const name = pattern.exec(req)?.[1];
				if (name === undefined) return [];
				return [
					isNodePath(name) || name.endsWith(".json") ? name : `${name}.js`,
				];
			})
			.filter((lib) => dir.exists(`lib/${lib}`));
	const out = new Set();
	const queue = libsNamed(PROGRAM_LIB, program);
	for (let lib = queue.shift(); lib !== undefined; lib = queue.shift()) {
		if (out.has(lib)) continue;
		out.add(lib);
		queue.push(...libsNamed(SIBLING, `lib/${lib}`));
	}
	return [...out, ...[...out].flatMap((lib) => READ_BY_PATH[lib] ?? [])];
}

module.exports = { programLibs };
