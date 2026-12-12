import { caught } from "./caught.js";
import { readCommitOrBroken } from "./commit-sha.js";
import { buildCutCommand, isCutOver } from "./cutover.js";
import { gitDirs } from "./git.js";
import { checkoutOfCommonDir } from "./main-checkout.js";
import { brokenError } from "./outcome-error.js";
import { WORKTREES } from "./worktree-dirs.js";

export type CommitHome =
	| { refused: false; okLine: string }
	| { refused: true; top: string };

export function readCommitHome(cwd: string): CommitHome {
	const dirs = gitDirs(cwd);
	if (dirs === null) throw brokenError("git cannot name this tree's git dirs");
	if (dirs.gitDir !== dirs.common)
		return {
			refused: false,
			okLine: "a linked worktree, which takes its session's commits",
		};
	const top = checkoutOfCommonDir(dirs.common);
	if (top === null)
		return {
			refused: false,
			okLine: "no checkout of its own: nothing to hold",
		};
	if (!isCutOver(top))
		return { refused: false, okLine: "the main checkout is not yet cut over" };
	if (readCommitOrBroken("HEAD", top) === null)
		return {
			refused: false,
			okLine: "HEAD is unborn: this commit starts main",
		};
	if (process.env.WFC_ALLOW_BRANCH)
		return {
			refused: false,
			okLine: "WFC_ALLOW_BRANCH is set: the founder's commit",
		};
	return { refused: true, top };
}

export const buildNoCommitsLine = (top: string) =>
	`the main checkout, ${top}, which takes no commits (#4229)`;

export const buildWorktreeRoute = () =>
	`your session's worktree under ${WORKTREES}/; ${buildCutCommand()} cuts one and prints its path`;

export function readHomeRefusal(root: string, writes: string): string | null {
	let home: CommitHome;
	try {
		home = readCommitHome(root);
	} catch (e) {
		return `refused, nothing written: whether ${root} takes commits could not be read (${caught(e).message}).`;
	}
	if (!home.refused) return null;
	return `refused, nothing written: this is ${buildNoCommitsLine(home.top)}, and this command commits ${writes}. Run it from ${buildWorktreeRoute()}.`;
}
