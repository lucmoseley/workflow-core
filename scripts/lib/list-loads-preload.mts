import childProcess from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";

type Starter = (...argv: unknown[]) => unknown;

const { log, starters }: { log: string; starters: string[] } = JSON.parse(
	process.env.WFC_LIST_LOADS ?? "",
);
delete process.env.WFC_LIST_LOADS;
const append = (line: object) =>
	fs.appendFileSync(log, `${JSON.stringify(line)}\n`);

registerHooks({
	load(url, context, nextLoad) {
		if (url.startsWith("file:")) append({ url });
		return nextLoad(url, context);
	},
});

let depth = 0;
const recording =
	(route: string, original: Starter): Starter =>
	(...argv) => {
		if (depth === 0) append({ route, argv });
		depth++;
		try {
			return original.apply(childProcess, argv);
		} finally {
			depth--;
		}
	};
for (const route of starters)
	Reflect.set(
		childProcess,
		route,
		recording(route, Reflect.get(childProcess, route)),
	);
syncBuiltinESMExports();
