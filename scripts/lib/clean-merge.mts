import { caught } from "./caught.js";
import { writeMergeTree } from "./git.js";
import { listTree } from "./git-objects.js";

export function readStagedAsMerged(
	root: string,
	theirs: string,
	index: ReadonlyMap<string, string>,
	paths: readonly string[],
): { merged: Set<string>; error: null } | { merged: null; error: string } {
	const matched = new Set<string>();
	if (paths.length === 0) return { merged: matched, error: null };
	const written = writeMergeTree(root, "HEAD", theirs);
	if (written.error !== null) return { merged: null, error: written.error };
	const conflicted = new Set(written.conflicted);
	const merged = new Map<string, string>();
	try {
		for (const e of listTree(written.tree, [...paths], { cwd: root }))
			merged.set(e.path, e.sha);
	} catch (e) {
		return { merged: null, error: caught(e).message };
	}
	for (const p of paths)
		if (!conflicted.has(p) && index.get(p) === merged.get(p)) matched.add(p);
	return { merged: matched, error: null };
}
