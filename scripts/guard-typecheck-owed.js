#!/usr/bin/env node
const { logger } = require("./lib/entry-input.js");
const hookBlock = require("./lib/hook-block");
const stopGuard = require("./lib/stop-guard");
const { redReport } = require("./lib/after-commit-notice.js");
const { short, takeRed } = require("./lib/after-commit-notice-host.mts");
const {
	readGitDirs,
	readOwnUnfinishedTypechecks,
	sweepDeadPending,
	TYPECHECK_WAIT_MS,
} = require("./lib/after-commit-run-file.mts");
const { sleepSync } = require("./lib/sleep-sync.mts");

const RED_PREFIX = ".typecheck-owed-nagged-";
const LIVE_PREFIX = ".typecheck-live-nagged-";
// guess, #6270
const POLL_MS = 500;
const RESEND =
	"Then re-send the message this turn was going to end on, its status marker included — this block discarded it.";

/** @returns {number} */
function waitMs() {
	const set = Number(process.env.WFC_TYPECHECK_WAIT_MS);
	return Number.isFinite(set) && set >= 0 ? set : TYPECHECK_WAIT_MS;
}

/**
 * @param {string} root
 * @param {string} sid
 */
function waitOut(root, sid) {
	const until = Date.now() + waitMs();
	const gitDirs = readGitDirs(root);
	sweepDeadPending(gitDirs);
	let live = readOwnUnfinishedTypechecks(gitDirs, sid);
	while (live.length > 0 && Date.now() < until) {
		sleepSync(POLL_MS);
		live = readOwnUnfinishedTypechecks(gitDirs, sid);
	}
	return live;
}

/**
 * @param {{pid: number, commit: string}} run
 * @returns {string}
 */
function buildStillRunningReason({ pid, commit }) {
	return `Your commit ${short(commit)}'s after-commit type-check is still running. Wait for it with a Bash call that returns when its run (pid ${pid}) ends: \`node -e 'const t=setInterval(()=>{try{process.kill(${pid},0)}catch{clearInterval(t)}},1000)'\` with \`timeout: 600000\`; a RED it finds is handed over on that Bash answer. ${RESEND}`;
}

/**
 * @param {{sessionId: string, root: string}} ctx
 */
function judge({ sessionId: sid, root }) {
	// #3824
	if (hookBlock.capSpent({ prefix: RED_PREFIX, sessionId: sid })) return;
	const log = logger("guard-typecheck-owed.js", root);
	let red = takeRed(root, sid, log);
	/** @type {{pid: number, commit: string}[]} */
	let live = [];
	if (!red) {
		live = waitOut(root, sid);
		red = takeRed(root, sid, log);
	}
	if (red) {
		hookBlock.blockStop({
			prefix: RED_PREFIX,
			sessionId: sid,
			reason: `${redReport(red)} ${RESEND}`,
		});
		return;
	}
	const [run] = live;
	if (run)
		hookBlock.blockStop({
			prefix: LIVE_PREFIX,
			sessionId: sid,
			reason: buildStillRunningReason(run),
		});
}

if (require.main === module) stopGuard.onPayload({ review: judge });
