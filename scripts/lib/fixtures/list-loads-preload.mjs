import childProcess from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";

const log = process.env.LIST_LOADS_LOG;
const append = (kind, value) =>
	fs.appendFileSync(log, `${JSON.stringify({ kind, value })}\n`);

registerHooks({
	load(url, context, nextLoad) {
		if (url.startsWith("file:")) append("module", url);
		return nextLoad(url, context);
	},
});

for (const route of [
	"spawn",
	"spawnSync",
	"exec",
	"execSync",
	"execFile",
	"execFileSync",
	"fork",
]) {
	const original = childProcess[route];
	childProcess[route] = (...argv) => {
		append("child", String(argv[0]));
		return original.apply(childProcess, argv);
	};
}
syncBuiltinESMExports();
