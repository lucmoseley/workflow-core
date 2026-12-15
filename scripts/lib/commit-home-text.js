const { buildCutCommand } = require("./cutover.js");
const { WORKTREES } = require("./worktree-dirs.js");

/**
 * @param {string} top
 * @param {string} [refuses]
 */
const buildMainCheckoutLine = (top, refuses = "commits") =>
	`the main checkout, ${top}, which takes no ${refuses} (#4229)`;

const MAIN_FOLLOWS =
	"Its `main` follows `origin/main` by the levelling step's fast-forward alone";

/**
 * @param {string} [worktrees]
 * @param {(name: string) => string} [at]
 */
const buildWorktreeRoute = (worktrees, at) =>
	`your own worktree under ${worktrees ?? WORKTREES}/ where you have one; where you have none, cut one with ${buildCutCommand(at)}, which prints its path`;

module.exports = { buildMainCheckoutLine, buildWorktreeRoute, MAIN_FOLLOWS };
