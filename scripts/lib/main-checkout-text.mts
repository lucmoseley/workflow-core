import { buildCutCommand } from "./cutover.js";
import { WORKTREES } from "./worktree-dirs.js";

export const buildMainCheckoutLine = (top: string, refuses: string): string =>
	`the main checkout, ${top}, which takes no ${refuses} (workflow-core#4229)`;

export const MAIN_FOLLOWS =
	"Its `main` follows `origin/main` by the levelling step's fast-forward alone";

export const buildWorktreeRoute = (
	worktrees?: string,
	at?: (name: string) => string,
): string =>
	`your own worktree under ${worktrees ?? WORKTREES}/ where you have one; where you have none, cut one with ${buildCutCommand(at)}, which prints its path`;
