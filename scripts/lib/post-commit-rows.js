const { caught, orFallback } = require("./caught.js");
const { commitRoute } = require("./commit-route.js");
const { readHookGitDir } = require("./hook-entry.js");
const { dispatch } = require("./precommit-dispatch.js");
const steps = require("./post-commit-steps.js");

/**
 * @typedef {import("./precommit-dispatch.js").RowResult} RowResult
 * @typedef {import("./precommit-dispatch.js").Row & {
 *   script: string,
 *   run: (
 *     io: import("./post-commit-steps.js").RunIo,
 *     programs: import("./post-commit-steps.js").Programs,
 *   ) => RowResult | Promise<RowResult>,
 * }} PostCommitRow
 */

/** @type {import("./precommit-dispatch.js").When} */
const GATED = { unlessRoutes: ["post-commit-stand-down"] };

/**
 * @param {string} id
 * @param {string} script
 * @param {PostCommitRow["run"]} run
 * @param {boolean} gated
 * @returns {PostCommitRow}
 */
const row = (id, script, run, gated) => ({
	id,
	script,
	arm: { always: true },
	...(gated && { when: GATED }),
	policy: "warn",
	run,
});

/**
 * @param {import("./post-commit-steps.js").RunIo} io
 * @returns {Promise<import("./precommit-dispatch.js").RowResult>}
 */
async function startAfterCommitRow(io) {
	const commit = io.readCommitted();
	if (!commit || io.readTopLevel() === null)
		return { exit: 0, stdout: "", stderr: "" };
	try {
		const { startAfterCommit } = require("./after-commit-start.mts");
		const said = await startAfterCommit({ cwd: io.cwd, env: io.env, commit });
		return { exit: 0, stdout: said, stderr: "" };
	} catch (e) {
		const host = require("./after-commit-notice-host.mts");
		const unrun = orFallback(
			() =>
				require("./after-commit-rows.mts")
					.armedRows({ cwd: io.cwd, env: io.env }, commit)
					.map((/** @type {{ id: string }} */ after) => after.id),
			[],
		);
		const left = host.recordOrReturn(
			io.cwd,
			io.env,
			require("./after-commit-ledger.mts").didNotRun(
				commit,
				unrun,
				`it could not start: ${caught(e).message.split("\n")[0]}`,
			),
		);
		return { exit: 0, stdout: "", stderr: left && `post-commit: ${left}\n` };
	}
}

/** @type {PostCommitRow[]} */
const ROWS = [
	row(
		"unpushed-report",
		"scripts/lib/landing-refs.js",
		steps.unpushedReport,
		false,
	),
	row(
		"claim-release",
		`scripts/${steps.PROGRAM_FILES.arbiter}`,
		steps.releaseClaimsRow,
		true,
	),
	row(
		"commit-record",
		`scripts/${steps.PROGRAM_FILES.arbiter}`,
		steps.recordCommitRow,
		true,
	),
	row(
		"hook-shims",
		`scripts/${steps.PROGRAM_FILES.keepShims}`,
		steps.keepShimsRow,
		false,
	),
	row(
		"dropped-review-tier",
		"scripts/lib/post-commit-steps.js",
		steps.droppedReviewTier,
		false,
	),
	row(
		"after-commit",
		"scripts/after-commit-run.mts",
		startAfterCommitRow,
		true,
	),
];

/**
 * @param {import("./post-commit-steps.js").HookIo} io
 * @param {{
 *   write: (fd: number, text: string) => void,
 *   interrupted?: () => Promise<number | null>,
 *   rows?: PostCommitRow[],
 *   programs?: import("./post-commit-steps.js").Programs,
 * }} opts
 * @returns {Promise<number>}
 */
function runPostCommit(
	io,
	{
		write,
		interrupted = async () => null,
		rows = ROWS,
		programs = steps.PROGRAMS,
	},
) {
	const run = steps.buildRunIo(io);
	return dispatch({
		rows,
		gates: "all",
		voice: { hook: "post-commit", noun: "step" },
		ports: {
			load: (step) => () => step.run(run, programs),
			write,
			interrupted,
			route: () => commitRoute("post-commit", readHookGitDir(io.cwd, io.env)),
		},
	});
}

module.exports = { ROWS, runPostCommit };
