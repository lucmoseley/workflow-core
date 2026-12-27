import fs from "node:fs";
import path from "node:path";
import arbiterStore from "./arbiter-store.js";
import { orFallback } from "./caught.js";
import {
	type ExecFn,
	isLinkedWorktree,
	REFUSAL_NAMED_MAX,
	readTrackedStatus,
	readUntrackedFiles,
} from "./dirty-tree.js";
import {
	execProgram,
	GIT_TIMEOUT_MS,
	gitBinary,
	gitSpawnOptions,
} from "./git.js";
import { relativeUnder } from "./is-under.mts";
import {
	createIsolated,
	isIsolatedOf,
	openKept,
	removeIsolated,
	sweepIsolated,
	type WorktreeFs,
} from "./isolated-worktree.js";
import { readClaimedElsewhere } from "./neighbour-dirt.js";
import type { Ledger } from "./own-selection.js";
import idSeam from "./session-id.js";
import { launchSnapshotTree } from "./tree-drift.js";

interface WorktreeSeams {
	execFn?: ExecFn;
	worktreeFs?: WorktreeFs;
	err?: { write: (s: string) => unknown };
}

interface SnapshotOptions extends WorktreeSeams {
	alive?: (pid: number) => boolean;
	sessionId?: string;
	ledger?: Ledger;
}

interface OwnerOptions {
	sessionId?: string;
	snapshotOwner?: number | null;
}

export interface PinnedTree {
	tree: string;
	head: string;
	carried: number;
	atHead: string[];
	error: null;
}

export type LaunchPin = PinnedTree | { error: string };

export type OpenedWorktree =
	| { dir: string; teardown: () => void; error: null }
	| { dir: null; teardown: null; error: string };

const LAUNCH_ROOT_ENV = "WFC_LAUNCH_ROOT";

export const launchRootEnv = (root: string): Record<string, string> => ({
	[LAUNCH_ROOT_ENV]: root,
});

export function readLaunchRoot(
	snapshot: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const root = env[LAUNCH_ROOT_ENV];
	return root && isIsolatedOf(root, snapshot) ? root : snapshot;
}

export function readTip(root: string, ref: string, execFn: ExecFn): string {
	const args = ["rev-parse", "--verify", "--quiet", ref];
	return orFallback(
		() =>
			String(
				execFn(
					gitBinary(),
					args,
					gitSpawnOptions(
						{
							cwd: root,
							encoding: "utf8",
							stdio: ["ignore", "pipe", "ignore"],
							timeout: GIT_TIMEOUT_MS,
						},
						args,
					),
				) ?? "",
			).trim(),
		"",
	);
}

export function readSweptStatus(
	root: string,
	{
		execFn,
		worktreeFs,
		err,
		alive,
	}: Required<WorktreeSeams> & Pick<SnapshotOptions, "alive">,
) {
	sweepIsolated(root, { execFn, worktreeFs, err, ...(alive ? { alive } : {}) });
	return {
		status: readTrackedStatus(root, execFn),
		untracked: readUntrackedFiles(root, execFn),
	};
}

// workflow-core#5717, workflow-core#7973
export function buildSnapshot(
	root: string,
	options: SnapshotOptions,
): LaunchPin {
	const {
		execFn = execProgram,
		worktreeFs = fs,
		err = process.stderr,
	} = options;
	const head = readTip(root, "HEAD", execFn);
	if (!head) return { error: "git would not name HEAD" };
	const { status, untracked } = readSweptStatus(root, {
		execFn,
		worktreeFs,
		err,
		...(options.alive ? { alive: options.alive } : {}),
	});
	if (status === null || untracked === null)
		return { error: "git would not say which files are uncommitted" };
	const uncommitted = new Set([...status.dirty, ...untracked]);
	const atHead = readNeighbourHeld(root, uncommitted, options);
	try {
		return {
			tree: launchSnapshotTree(root, { atHead }),
			head,
			carried: uncommitted.size - atHead.length,
			atHead,
			error: null,
		};
	} catch (error) {
		return { error: `could not write the launch snapshot: ${error}` };
	}
}

function readNeighbourHeld(
	root: string,
	uncommitted: Set<string>,
	options: SnapshotOptions,
): string[] {
	const sessionId = options.sessionId || idSeam.fromEnv();
	if (!sessionId || uncommitted.size === 0) return [];
	if (isLinkedWorktree(root, options.execFn ?? execProgram)) return [];
	const held = readClaimedElsewhere(sessionId, {
		tree: root,
		...(options.ledger ? { source: options.ledger } : {}),
	});
	return [...held].filter((p) => uncommitted.has(p)).sort();
}

export function openWorktree(
	root: string,
	{
		execFn = execProgram,
		worktreeFs = fs,
		err = process.stderr,
		pid = process.pid,
		tree,
		owner = null,
		head,
	}: WorktreeSeams & {
		pid?: number;
		tree?: string;
		head?: string;
		owner?: number | null;
	},
): OpenedWorktree {
	const at = {
		execFn,
		worktreeFs,
		err,
		...(head === undefined ? {} : { head }),
	};
	const kept =
		tree === undefined || owner === null
			? null
			: openKept(root, { ...at, owner, tree });
	if (kept !== null)
		return { dir: kept.dir, teardown: kept.release, error: null };
	const made = createIsolated(root, {
		...at,
		pid,
		...(tree === undefined ? {} : { tree }),
	});
	if (made.error !== null)
		return { dir: null, teardown: null, error: made.error };
	const { dir } = made;
	return {
		dir,
		teardown: () => removeIsolated(root, dir, { execFn, worktreeFs, err }),
		error: null,
	};
}

export const openPinned = (
	root: string,
	{ tree, head }: Pick<PinnedTree, "tree" | "head">,
	options: WorktreeSeams & OwnerOptions & { pid?: number },
): OpenedWorktree =>
	openWorktree(root, {
		...options,
		tree,
		head,
		owner: readSnapshotOwner(options),
	});

function readSnapshotOwner(options: OwnerOptions): number | null {
	if (options.snapshotOwner !== undefined) return options.snapshotOwner;
	const sessionId = options.sessionId || idSeam.fromEnv();
	return sessionId ? arbiterStore.liveSessionPid(sessionId) : null;
}

export const inSnapshot = (
	word: string,
	root: string,
	snapshot: string,
): string => {
	const rel = path.isAbsolute(word) ? relativeUnder(root, word) : null;
	return rel === null ? word : path.join(snapshot, rel);
};

export function namedList(paths: string[]): string {
	const rest = paths.length - REFUSAL_NAMED_MAX;
	return (
		paths.slice(0, REFUSAL_NAMED_MAX).join(" ") +
		(rest > 0 ? ` (and ${String(rest)} more)` : "")
	);
}

export const fallbackLine = (label: string, why: string): string =>
	`${label}: ${why} — reading the working tree instead.\n`;

const snapshotLine = (
	label: string,
	root: string,
	dir: string,
	{ head, carried }: PinnedTree,
): string =>
	`${label}: running in a detached worktree at ${path.relative(root, dir)}, at ${head}, reading a launch snapshot of this tree that carries ${String(carried)} uncommitted file(s).\n`;

const neighbourLine = (label: string, { atHead }: PinnedTree): string | null =>
	atHead.length === 0
		? null
		: `${label}: ${String(atHead.length)} uncommitted file(s) another live session holds are read at HEAD's version, not theirs: ${namedList(atHead)}\n`;

export function announceSnapshot(
	label: string,
	pin: PinnedTree,
	{
		root,
		dir,
		out,
		err,
	}: { root: string; dir: string } & Record<
		"out" | "err",
		{ write: (s: string) => unknown }
	>,
): void {
	out.write(snapshotLine(label, root, dir, pin));
	const theirs = neighbourLine(label, pin);
	if (theirs !== null) err.write(theirs);
}
