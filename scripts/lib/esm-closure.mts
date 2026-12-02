import { createRequire } from "node:module";
import path from "node:path";
import { readText } from "./file-read.js";
import { relativeUnder } from "./is-under.mts";
import { runtimeStatementLoads } from "./local-requires.js";

function readEsmImports(file: string): string[] {
	const read = readText(file);
	return read.state === "read"
		? runtimeStatementLoads(read.data).map((spec) =>
				path.resolve(path.dirname(file), spec),
			)
		: [];
}

// The ESM loader caches modules apart from require.cache:
// https://nodejs.org/api/modules.html#requirecache
function withEsmImports(keys: readonly string[]): string[] {
	const seen = new Set(keys);
	const queue = keys.filter((k) => k.endsWith(".mts"));
	for (let file = queue.pop(); file !== undefined; file = queue.pop())
		for (const dep of readEsmImports(file))
			if (!seen.has(dep)) {
				seen.add(dep);
				if (dep.endsWith(".mts")) queue.push(dep);
			}
	return [...seen];
}

export function loadedUnder(root: string): string[] {
	return withEsmImports(Object.keys(createRequire(import.meta.url).cache))
		.flatMap((f) => relativeUnder(root, f) ?? [])
		.map((rel) => rel.split(path.sep).join("/"));
}
