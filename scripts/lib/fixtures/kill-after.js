const childProcess = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");

const { KILL_SCRIPT = "", KILL_AFTER = "" } = process.env;

// #8589
/**
 * @param {Record<string, any>} mod
 * @param {string} name
 * @param {(args: any[]) => string} describe
 */
function killAfter(mod, name, describe) {
	const real = mod[name];
	mod[name] = (/** @type {any[]} */ ...args) => {
		const result = real(...args);
		if (`${name} ${describe(args)}`.includes(KILL_AFTER))
			process.kill(process.pid, "SIGKILL");
		return result;
	};
}

if (KILL_AFTER && process.argv[1]?.endsWith(KILL_SCRIPT)) {
	killAfter(fs, "renameSync", ([, to]) => String(to));
	killAfter(fs, "appendFileSync", ([file]) => String(file));
	killAfter(fs, "rmSync", ([file]) => String(file));
	for (const name of ["spawnSync", "execFileSync"])
		killAfter(childProcess, name, ([file, args]) =>
			[file, ...(Array.isArray(args) ? args : [])].join(" "),
		);
	syncBuiltinESMExports();
}
