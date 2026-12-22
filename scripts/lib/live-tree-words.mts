import path from "node:path";
import { orFallback } from "./caught.js";
import { deref } from "./deref.js";
import { gitOutcome, HOOK_GIT_TIMEOUT_MS } from "./git.js";
import { sessionTree } from "./host-root.js";
import { isUnder, relativeUnder } from "./is-under.mts";
import { readLinkedPaths } from "./isolated-worktree.js";

const PATH_TOKEN = /[^\s'"`=:;&|()<>,]+/g;

const UNREAD_EXPANSION = /\$[\w{(]|`/;

export const mapPathTokens = (
	word: string,
	map: (token: string) => string,
): string => word.replace(PATH_TOKEN, map);

function pathsIn(word: string): string[] {
	const tokens = word.match(PATH_TOKEN) ?? [];
	const holdsAbsolute = tokens.slice(1).some((t) => path.isAbsolute(t));
	return holdsAbsolute ? tokens : [word, ...tokens];
}

// #8402
export function readSnapshotRoot(
	words: readonly string[],
	cwd: string,
): string | null {
	if (words.some((word) => UNREAD_EXPANSION.test(word))) return null;
	return orFallback(() => {
		const root = sessionTree({ cwd });
		if (root === null) return null;
		return namesUnsnapshotted(words, deref(cwd), root) ? null : root;
	}, null);
}

function holdsIgnored(rels: readonly string[], root: string): boolean {
	const linked = readLinkedPaths(root);
	const asked = rels
		.filter((rel) => rel !== "" && !isUnder(rel, linked, path.sep))
		.map((rel) => `./${rel}`);
	if (asked.length === 0) return false;
	const read = gitOutcome(
		["check-ignore", "--", ...asked],
		[1],
		root,
		HOOK_GIT_TIMEOUT_MS,
	);
	return !read.ok || read.out !== "";
}

function namesUnsnapshotted(
	words: readonly string[],
	cwd: string,
	root: string,
): boolean {
	const rels: string[] = [];
	for (const token of new Set([".", ...words.flatMap(pathsIn)])) {
		const rel = relativeUnder(root, path.resolve(cwd, token));
		if (rel !== null) rels.push(rel);
		else if (!path.isAbsolute(token)) return true;
	}
	return holdsIgnored(rels, root);
}
