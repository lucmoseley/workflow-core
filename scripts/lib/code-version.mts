import path from "node:path";
import { byCodeUnit } from "./by-code-unit.js";
import { dataOrNull, readText } from "./file-read.js";
import { walkReach } from "./guard-reach.js";
import { hashOf } from "./result-store.mts";
import { isJsPath } from "./test-kind.mts";

const SCRIPTS = path.dirname(import.meta.dirname);

export function codeVersion(rel: string, root = SCRIPTS): string {
	const reached = walkReach(
		[rel],
		(paths) => paths.map((p) => dataOrNull(readText(path.join(root, p)))),
		{ follow: ["require", "import"], keep: (e) => isJsPath(e.to) },
	);
	return hashOf([...reached].sort(([a], [b]) => byCodeUnit(a, b)));
}
