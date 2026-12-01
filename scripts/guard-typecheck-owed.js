#!/usr/bin/env node
const { logger } = require("./lib/entry-input.js");
const hookBlock = require("./lib/hook-block");
const stopGuard = require("./lib/stop-guard");
const { redReport } = require("./lib/after-commit-notice.js");
const { takeRed } = require("./lib/after-commit-notice-host.mts");

/**
 * @param {{sessionId: string, root: string}} ctx
 */
function judge({ sessionId: sid, root }) {
	// #3824
	if (hookBlock.capSpent({ prefix: ".typecheck-owed-nagged-", sessionId: sid }))
		return;
	const red = takeRed(root, sid, logger("guard-typecheck-owed.js", root));
	if (!red) return;
	hookBlock.blockStop({
		prefix: ".typecheck-owed-nagged-",
		sessionId: sid,
		reason: `${redReport(red)} Then re-send the message this turn was going to end on, its status marker included — this block discarded it.`,
	});
}

if (require.main === module) stopGuard.onPayload({ review: judge });
