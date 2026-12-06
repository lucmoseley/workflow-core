import { GIT_TIMEOUT_MS, spawnGitSync } from "./git.js";
import { listTree } from "./git-objects.js";

export function readStagedAsMerged(
	root: string,
	theirs: string,
	index: ReadonlyMap<string, string>,
	paths: readonly string[],
): Set<string> {
	const matched = new Set<string>();
	if (paths.length === 0) return matched;
	const r = spawnGitSync(
		[
			"-C",
			root,
			"merge-tree",
			"--write-tree",
			"--name-only",
			"-z",
			"HEAD",
			theirs,
		],
		{
			encoding: "utf8",
			timeout: GIT_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	if (r.error || (r.status !== 0 && r.status !== 1)) return matched;
	const [tree, ...rest] = String(r.stdout).split("\0");
	if (!tree) return matched;
	const end = rest.indexOf("");
	const conflicted = new Set(
		r.status === 1 ? rest.slice(0, end < 0 ? rest.length : end) : [],
	);
	const merged = new Map<string, string>();
	try {
		for (const e of listTree(tree, [...paths], { cwd: root }))
			merged.set(e.path, e.sha);
	} catch {
		return matched;
	}
	for (const p of paths)
		if (!conflicted.has(p) && index.get(p) === merged.get(p)) matched.add(p);
	return matched;
}
