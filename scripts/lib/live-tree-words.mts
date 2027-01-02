import path from "node:path";
import { caught } from "./caught.js";
import { deref } from "./deref.js";
import { gitOutcome, HOOK_GIT_TIMEOUT_MS } from "./git.js";
import { sessionTree } from "./host-root.js";
import { isUnder, relativeUnder } from "./is-under.mts";
import { readLinkedPaths } from "./isolated-worktree.js";

const PATH_TOKEN = /[^\s'"`=:;&|()<>,]+/g;

export const PATH_VARS = ["PYTHONPATH", "NODE_PATH"] as const;

const UNREAD_EXPANSION = /\$[\w{(]|`/;

export const mapPathTokens = (
	word: string,
	map: (token: string) => string,
): string => word.replace(PATH_TOKEN, map);

export const readPathVars = (env: NodeJS.ProcessEnv): [string, string][] =>
	PATH_VARS.flatMap((name): [string, string][] => {
		const value = env[name];
		return value ? [[name, value]] : [];
	});

function pathsIn(word: string): string[] {
	const tokens = word.match(PATH_TOKEN) ?? [];
	const holdsAbsolute = tokens.slice(1).some((t) => path.isAbsolute(t));
	return holdsAbsolute ? tokens : [word, ...tokens];
}

type SnapshotRoot =
	| { root: string; error: null }
	| { root: null; error: string | null };

const LIVE: SnapshotRoot = { root: null, error: null };

// workflow-core#8402
export function readSnapshotRoot(
	words: readonly string[],
	cwd: string,
): SnapshotRoot {
	if (words.some((word) => UNREAD_EXPANSION.test(word))) return LIVE;
	try {
		const root = sessionTree({ cwd });
		if (root === null || hasUnsnapshotted(words, deref(cwd), root)) return LIVE;
		return { root, error: null };
	} catch (error) {
		return {
			root: null,
			error: `git would not say whether the command names an ignored path: ${caught(error).message}`,
		};
	}
}

function hasIgnored(rels: readonly string[], root: string): boolean {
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
	if (!read.ok) throw new Error(read.why);
	return read.out !== "";
}

function hasUnsnapshotted(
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
	return hasIgnored(rels, root);
}
