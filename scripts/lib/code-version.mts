import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { byCodeUnit } from "./by-code-unit.js";
import { orFallback } from "./caught.js";
import { walkReach } from "./guard-reach.js";
import { hashOf } from "./result-store.mts";
import { isJsPath } from "./test-kind.mts";

const CODE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

export function codeVersion(rel: string, root = CODE_ROOT): string {
	const reached = walkReach(
		[rel],
		(paths) =>
			paths.map((p) =>
				orFallback(() => fs.readFileSync(path.join(root, p), "utf8"), null),
			),
		{ follow: ["require", "import"], keep: (e) => isJsPath(e.to) },
	);
	return hashOf([...reached].sort(([a], [b]) => byCodeUnit(a, b)));
}
