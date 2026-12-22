import { createRequire } from "node:module";
import path from "node:path";
import { dataOrThrow, readText } from "./file-read.js";
import { relativeUnder } from "./is-under.mts";
import { runtimeStatementLoads } from "./local-requires.js";
import { isEsmPath } from "./test-kind.mts";

function readEsmImports(file: string): string[] {
	const text = dataOrThrow(readText(file));
	return text === null
		? []
		: runtimeStatementLoads(text).map((spec) =>
				path.resolve(path.dirname(file), spec),
			);
}

// The ESM loader caches modules apart from require.cache:
// https://nodejs.org/api/esm.html#no-requirecache
function withEsmImports(keys: readonly string[]): string[] {
	const seen = new Set(keys);
	const queue = keys.filter(isEsmPath);
	for (let file = queue.pop(); file !== undefined; file = queue.pop())
		for (const dep of readEsmImports(file))
			if (!seen.has(dep)) {
				seen.add(dep);
				if (isEsmPath(dep)) queue.push(dep);
			}
	return [...seen];
}

export function loadedUnder(root: string): string[] {
	return withEsmImports(Object.keys(createRequire(import.meta.url).cache))
		.flatMap((f) => relativeUnder(root, f) ?? [])
		.map((rel) => rel.split(path.sep).join("/"));
}
