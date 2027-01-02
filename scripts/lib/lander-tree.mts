import fs from "node:fs";
import path from "node:path";
import {
	holderAlive,
	readCurrentBootId,
	readOwnIdentity,
} from "./arbiter-proc.js";
import { caught } from "./caught.js";
import { porcelainEntries } from "./dirty-tree.js";
import { execGit, GIT_TIMEOUT_MS } from "./git.js";
import { readLinkedPaths } from "./isolated-worktree.js";

// guess, workflow-core#8646
const BOOT_CHARS = 8;
const USES = ["merge", "registry"] as const;
export type LanderTreeUse = (typeof USES)[number];

const NAME = new RegExp(
	`^queue-lander-(?:${USES.join("|")})-(?:(\\d+)-(\\d+)-([0-9a-f]{${BOOT_CHARS}})-)?[A-Za-z0-9]{6}$`,
);

interface Maker {
	pid: number;
	procStart: string;
	boot: string;
}

export function buildLanderTreePrefix(use: LanderTreeUse): string {
	const { pid, procStart, bootId } = readOwnIdentity();
	const maker =
		procStart && bootId
			? `${pid}-${procStart}-${bootId.slice(0, BOOT_CHARS)}-`
			: "";
	return `queue-lander-${use}-${maker}`;
}

export function parseLanderTreeName(
	dir: string,
): { maker: Maker | null } | null {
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
const MACHINE_TREES = ["AUTO_MERGE", "HEAD", "ORIG_HEAD"];

export function findHandEdit(dir: string): string | null {
	const git = (...args: string[]): string =>
		execGit(["--no-optional-locks", ...args], {
			cwd: dir,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: GIT_TIMEOUT_MS,
		});
	try {
		const lock = path.join(
			git("rev-parse", "--absolute-git-dir").trim(),
			"locked",
		);
		if (
			fs.existsSync(lock) &&
			fs.readFileSync(lock, "utf8").trim() === "initializing"
		)
			return null;
		const links = new Set(readLinkedPaths(dir));
		const status = git(
			"status",
			"--porcelain=v1",
			"-z",
			"--no-renames",
			"--untracked-files=all",
		);
		for (const { xy, path: file } of porcelainEntries(status)) {
			if (UNMERGED.has(xy)) return `an unmerged file, ${file}`;
			if (xy === "??") {
				if (
					links.has(file) &&
					fs.lstatSync(path.join(dir, file)).isSymbolicLink()
				)
					continue;
				return `an untracked file, ${file}`;
			}
			if (xy[1] !== " ") return `an unstaged edit, ${file}`;
		}
		const isStaged = (ref: string): boolean => {
			try {
				git("diff-index", "--cached", "--quiet", ref, "--");
				return true;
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

export function isExemptLanderTree(dir: string): boolean {
	const tree = parseLanderTreeName(dir);
	if (tree === null) return false;
	return (
		(tree.maker !== null && isMakerAlive(tree.maker)) ||
		findHandEdit(dir) === null
	);
}
