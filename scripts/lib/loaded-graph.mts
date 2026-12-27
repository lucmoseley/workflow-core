import fs from "node:fs";
import path from "node:path";
import { relativeUnder } from "./is-under.mts";
import { localRequires } from "./local-requires.js";

const RESOLVED_AS = ["", ".js", ".json", "/index.js"];

const isFile = (p: string): boolean =>
	fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true;

function localLoads(file: string, source: string): string[] {
	return localRequires(source).flatMap((spec) => {
		const base = path.resolve(path.dirname(file), spec);
		const found = RESOLVED_AS.map((tail) => base + tail).find(isFile);
		return found === undefined ? [] : [found];
	});
}

export function loadedSources(
	entries: readonly string[],
	root: string,
): Map<string, string> {
	const loaded = new Map<string, string>();
	const walk = (file: string): void => {
		const rel = relativeUnder(root, file);
		if (!rel || loaded.has(rel) || rel.includes("node_modules")) return;
		const source = fs.readFileSync(file, "utf8");
		loaded.set(rel, source);
		for (const child of localLoads(file, source)) walk(child);
	};
	for (const entry of entries) if (isFile(entry)) walk(entry);
	return loaded;
}
