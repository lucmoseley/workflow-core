/**
 * @typedef {{ at: string, command: string, output: string, cut: boolean }} RedTry
 * @typedef {(sid: string) => RedTry | null} TakeRed
 * @typedef {(sid: string) => string[]} TakeNotices
 */

const NOTICE_DIR = "after-commit";
const LEDGER_DIR = "after-commit-runs";

/**
 * @param {RedTry} red
 * @returns {string}
 */
function redReport({ at, command, output, cut }) {
	return `Your commit's after-commit type-check ran RED at ${at}, which reports and does not block: \`${command}\` said
${output}${cut ? "\n… cut here; the command prints the rest." : ""}
It ran on the committed tree alone, so the error is in HEAD as committed. Fix any error your work caused: ci.yml's Typecheck step is the gate.`;
}

/**
 * @param {string} _command
 * @param {import("./core-contract.js").CoreContext & { takeRed: TakeRed, takeNotices: TakeNotices }} ctx
 */
function decide(_command, ctx) {
	if (!ctx.session || ctx.agent) return null;
	const red = ctx.takeRed(ctx.session);
	const said = [
		...ctx.takeNotices(ctx.session),
		...(red ? [redReport(red)] : []),
	];
	return said.length > 0 ? { context: said.join("\n\n") } : null;
}

module.exports = {
	NOTICE_DIR,
	LEDGER_DIR,
	field: "command",
	noun: "after-commit report",
	decide,
	redReport,
};
