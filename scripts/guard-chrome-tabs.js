#!/usr/bin/env node
// #4977
const fs = require("node:fs");
const path = require("node:path");
const { isPrintMode } = require("./lib/background-start.js");
const { writeFileAtomic } = require("./lib/atomic-write.js");
const { orFallback } = require("./lib/caught.js");
const hookBlock = require("./lib/hook-block");
const { markersDir } = require("./lib/marker-root.js");
const stopGuard = require("./lib/stop-guard");

const USED_PREFIX = ".chrome-tools-used-";
const SEEN_PREFIX = ".chrome-tabs-seen-";
const NAGGED_PREFIX = ".chrome-tabs-nagged-";

/** @typedef {import("./lib/chrome-child.js").OpenTab} OpenTab */

/**
 * @param {string} prefix
 * @param {string} sid
 */
const markerFile = (prefix, sid) =>
	path.join(markersDir(hookBlock.repoRoot()), prefix + sid);

/**
 * @param {import("./lib/stop-guard.js").StopPayload} payload
 * @param {string} sid
 * @returns {OpenTab[] | null}
 */
function tabsLeft(payload, sid) {
	const sessionTranscript = require("./lib/session-transcript");
	const { parseJsonlRow } = require("./lib/jsonl.js");
	const { createTabTally } = require("./lib/chrome-child.js");
	const file = sessionTranscript.resolve(payload, sid);
	if (!file) return null;
	const tally = createTabTally({ missingIsEmpty: true });
	for (const line of sessionTranscript.read(file).split("\n"))
		tally.read(parseJsonlRow(line));
	return tally.left();
}

/** @param {OpenTab[]} left */
function buildReason(left) {
	const { named } = require("./lib/chrome-child.js");
	return [
		`This session's Chrome tab group still holds ${left.length} tab(s): ${left.map((t) => `${t.tabId} ${named(t)}`).join(", ")}.`,
		"A session holding the Chrome tools itself closes every tab it opened, the one `tabs_context_mcp` made included, until its group is gone (browser-ladder skill §Safety). Close each with `tabs_close_mcp`, and never a tab outside your own group.",
		"Where you leave one open on purpose for the founder to act in, name it by title and URL in your reply instead: this check lets the same tabs stand once told.",
		"Then re-send the message this turn was going to end on, its status marker included — this block discarded it.",
	].join("\n");
}

/**
 * @param {{sessionId: string, payload: import("./lib/stop-guard.js").StopPayload}} ctx
 */
function judge({ sessionId: sid, payload }) {
	if (payload.hook_event_name === "PostToolUse") {
		if (!isPrintMode(process.env))
			writeFileAtomic(markerFile(USED_PREFIX, sid), "");
		return;
	}
	if (!fs.existsSync(markerFile(USED_PREFIX, sid))) return;
	const left = tabsLeft(payload, sid);
	if (!left || left.length === 0) return;
	const seenFile = markerFile(SEEN_PREFIX, sid);
	const tabs = left
		.map((t) => t.tabId)
		.sort((a, b) => a - b)
		.join(",");
	if (orFallback(() => fs.readFileSync(seenFile, "utf8"), "") === tabs) return;
	if (
		hookBlock.blockStop({
			prefix: NAGGED_PREFIX,
			sessionId: sid,
			reason: buildReason(left),
		})
	)
		writeFileAtomic(seenFile, tabs);
}

if (require.main === module) stopGuard.onPayload({ review: judge });
