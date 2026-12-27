const childProcess = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");

// #8589
/**
 * @param {string} script
 * @param {(call: string) => void} onCall
 */
function watchCalls(script, onCall) {
	if (!process.argv[1]?.endsWith(script)) return;
	/**
	 * @param {Record<string, any>} mod
	 * @param {string} name
	 * @param {(args: any[]) => string} describe
	 */
	const watch = (mod, name, describe) => {
		const real = mod[name];
		mod[name] = (/** @type {any[]} */ ...args) => {
			const result = real(...args);
			onCall(`${name} ${describe(args)}`);
			return result;
		};
	};
	watch(fs, "renameSync", ([, to]) => String(to));
	watch(fs, "appendFileSync", ([file]) => String(file));
	watch(fs, "rmSync", ([file]) => String(file));
	for (const name of ["spawnSync", "execFileSync"])
		watch(childProcess, name, ([file, args]) =>
			[file, ...(Array.isArray(args) ? args : [])].join(" "),
		);
	syncBuiltinESMExports();
}

module.exports = { watchCalls };
