// The queue lander's throwaway worktrees: how one is named after the process
// that made it, and whether it may be removed (#8646).

import fs from "node:fs";
import path from "node:path";
import {
	holderAlive,
	readCurrentBootId,
	readOwnIdentity,
} from "./arbiter-proc.js";
import { caught } from "./caught.js";
import { execGit } from "./git.js";
import { readLinkedPaths } from "./isolated-worktree.js";

const BOOT_CHARS = 8;
const GIT_TIMEOUT_MS = 120 * 1000;

// The maker is in the folder's name, so a lander killed during `worktree add`
// still leaves a tree that says who made it. The last six are mkdtemp's.
const NAME =
	/^queue-lander-(?:merge|registry)-(?:(\d+)-(\d+)-([0-9a-f]{8})-)?[A-Za-z0-9]{6}$/;

interface Maker {
	pid: number;
	procStart: string;
	boot: string;
}

export function buildLanderTreePrefix(program: string, use: string): string {
	const { pid, procStart, bootId } = readOwnIdentity();
	const maker =
		procStart && bootId
			? `${pid}-${procStart}-${bootId.slice(0, BOOT_CHARS)}-`
			: "";
	return `${program}-${use}-${maker}`;
}

/** null: not a lander tree. A null maker: the name records none. */
export function readLanderTree(dir: string): { maker: Maker | null } | null {
	const named = NAME.exec(path.basename(dir));
	if (named === null) return null;
	const [, pid, procStart, boot] = named;
	return {
		maker:
			pid && procStart && boot ? { pid: Number(pid), procStart, boot } : null,
	};
}

export function isMakerAlive({ pid, procStart, boot }: Maker): boolean {
	const now = readCurrentBootId();
	return (
		(now === null || now.startsWith(boot)) && holderAlive({ pid, procStart })
	);
}

const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
// Each is a tree git or the lander staged itself: a merge in progress, a clean
// tree, and the soft reset a batch's gates run in.
const MACHINE_TREES = ["AUTO_MERGE", "HEAD", "ORIG_HEAD"];

/** What the tree holds that no merge made; null where it holds nothing such. */
export function findHandEdit(dir: string): string | null {
	const git = (...args: string[]): string =>
		execGit(["--no-optional-locks", ...args], {
			cwd: dir,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: GIT_TIMEOUT_MS,
		});
	try {
		const links = new Set(readLinkedPaths(dir));
		const entries = git(
			"status",
			"--porcelain=v1",
			"-z",
			"--no-renames",
			"--untracked-files=all",
		)
			.split("\0")
			.filter(Boolean);
		for (const entry of entries) {
			const state = entry.slice(0, 2);
			const file = entry.slice(3);
			if (UNMERGED.has(state)) return `an unmerged file, ${file}`;
			if (state === "??") {
				if (
					links.has(file) &&
					fs.lstatSync(path.join(dir, file)).isSymbolicLink()
				)
					continue;
				return `an untracked file, ${file}`;
			}
			if (state[1] !== " ") return `an unstaged edit, ${file}`;
		}
		const staged = git("write-tree").trim();
		const isStaged = (ref: string): boolean => {
			try {
				return (
					git("rev-parse", "--verify", "-q", `${ref}^{tree}`).trim() === staged
				);
			} catch {
				return false;
			}
		};
		return MACHINE_TREES.some(isStaged)
			? null
			: "a staged change no merge made";
	} catch (err) {
		return `a state git would not read (${caught(err).message.trim()})`;
	}
}

/** A tree the orphaned-edit check files nothing for. */
export function isLanderOnly(dir: string): boolean {
	const tree = readLanderTree(dir);
	if (tree === null) return false;
	return (
		(tree.maker !== null && isMakerAlive(tree.maker)) ||
		findHandEdit(dir) === null
	);
}
