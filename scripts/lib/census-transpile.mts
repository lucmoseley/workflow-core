import { createRequire } from "node:module";
import path from "node:path";
import type * as Ts from "typescript";
import { orFallback } from "./caught.js";

export class DigestUnavailable extends Error {}

let typescript: typeof Ts | undefined;

function loadTypescript(): typeof Ts {
	if (typescript) return typescript;
	for (const from of [
		path.join(process.cwd(), "package.json"),
		import.meta.filename,
	]) {
		const loaded: typeof Ts | null = orFallback(
			() => createRequire(from)("typescript"),
			null,
		);
		if (loaded) {
			typescript = loaded;
			return typescript;
		}
	}
	throw new DigestUnavailable(
		"typescript is not installed, so no JavaScript guard can be digested — run npm install.",
	);
}

export function transpile(rel: string, text: string): string {
	const ts = loadTypescript();
	return ts.transpileModule(text, {
		compilerOptions: {
			removeComments: true,
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.Preserve,
			allowJs: true,
		},
		fileName: rel,
	}).outputText;
}
