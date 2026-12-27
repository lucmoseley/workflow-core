import fs from "node:fs";
import path from "node:path";
import { dataOrThrow, readText } from "./file-read.js";

// workflow-core#6237
export const TREE_LISTING = ".wfc-tree-listing";

export function writeTreeListing(dir: string, paths: string[]) {
	fs.writeFileSync(path.join(dir, TREE_LISTING), paths.join("\0"));
}

export function readTreeListing(root: string): Set<string> | null {
	const text = dataOrThrow(readText(path.join(root, TREE_LISTING)));
	if (text === null) return null;
	const listed = new Set<string>();
	for (const rel of text.split("\0")) {
		let at = rel;
		while (at && at !== "." && !listed.has(at)) {
			listed.add(at);
			at = path.posix.dirname(at);
		}
	}
	return listed;
}
