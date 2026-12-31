import path from "node:path";
import type { KitContext } from "./kit-context.js";

export function existingDir(p: string, statKind: KitContext["statKind"]) {
	let d = p;
	while (statKind(d) !== "dir") {
		const up = path.dirname(d);
		if (up === d) return d;
		d = up;
	}
	return d;
}
