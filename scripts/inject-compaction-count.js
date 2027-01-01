#!/usr/bin/env node
// #5865
const fs = require("node:fs");
const { asObject } = require("./lib/json-shape.mts");
const path = require("node:path");
const hookBlock = require("./lib/hook-block");
const { readFdAll } = require("./lib/read-fd.js");
const { markersDir } = require("./lib/marker-root");
const sessionTranscript = require("./lib/session-transcript");
const {
	PENDING_PREFIX,
	recordCompactions,
	buildCompactionSentence,
	compactionAdvice,
	buildCompactionNotice,
	COMPACTION_BACKSTOP,
} = require("./lib/compaction-set");
const { buildStateFile } = require("./lib/build-state");
const { readClaimedIssues } = require("./lib/arbiter-issue-claims");
const { isSubagentPayload } = require("./lib/subagent-payload");
const { autocompactions } = require("./lib/transcript");
const { readText } = require("./lib/file-read.js");
const { envelope } = require("./lib/hook-envelope.js");
const { writeFd } = require("./lib/write-fd.js");
const { prefixedFailOpenLogger } = require("./lib/fail-open-logger.js");

const TRIGGER_PREFIX = ".compaction-trigger-";
// guess, #8739: well inside the hook's 10 s timeout
const LABEL_READ_MS = 4000;

const logFailOpen = prefixedFailOpenLogger("inject-compaction-count");

/** @param {string} sid */
const triggerFile = (sid) =>
	path.join(markersDir(hookBlock.repoRoot()), TRIGGER_PREFIX + sid);

/**
 * @param {string} sid
 * @returns {string | null}
 */
function takeTrigger(sid) {
	const file = triggerFile(sid);
	const got = readText(file);
	if (got.state === "unreadable")
		logFailOpen("trigger marker unreadable", got.error);
	if (got.state !== "read") return null;
	const trigger = got.data.trim();
	try {
		fs.unlinkSync(file);
	} catch (err) {
		logFailOpen("trigger marker undeletable", err);
	}
	return trigger;
}

/**
 * @param {{transcript_path?: unknown}} payload
 * @param {string} sid
 * @returns {{additionalContext: string, systemMessage?: string} | null}
 */
function afterCompaction(payload, sid) {
	const trigger = takeTrigger(sid);
	if (trigger === null || trigger === "manual") return null;
	const file = sessionTranscript.resolve(payload, sid);
	if (!file) {
		logFailOpen("transcript", new Error("not found"));
		return null;
	}
	let earlier;
	try {
		earlier = autocompactions(sessionTranscript.read(file), "main");
	} catch (err) {
		logFailOpen("transcript unreadable", err);
		return null;
	}
	const pending = `${PENDING_PREFIX}${new Date().toISOString()}`;
	const count = recordCompactions(sid, [...earlier, pending]);
	const unit = unitOf(sid);
	const backstop = count >= COMPACTION_BACKSTOP;
	const command = backstop && unit.issue ? commandOf(unit.issue) : null;
	return {
		additionalContext: `${buildCompactionSentence(count)} ${compactionAdvice(count, { ...unit, command }, sid)}`,
		...(backstop && {
			systemMessage: buildCompactionNotice(count, command),
		}),
	};
}

/**
 * The issue's own `takes:` command, or null where it carries none or the
 * tracker would not answer.
 * @param {number} issue
 * @returns {string | null}
 */
function commandOf(issue) {
	try {
		const { trackerOf } = require("./lib/outstanding-line.js");
		const { ghJson } = require("./lib/gh.js");
		const { labelNames } = require("./lib/json-shape.mts");
		const { loneCommandOf, takesOf } = require("./lib/takes-label.js");
		const tracker = trackerOf();
		if (!tracker) return null;
		const read = asObject(
			ghJson(["api", `repos/${tracker}/issues/${issue}`], {
				timeout: LABEL_READ_MS,
			}),
		);
		const kind = loneCommandOf(takesOf(labelNames(read?.labels)));
		return kind ? `/${kind} ${issue}` : null;
	} catch (err) {
		logFailOpen("issue labels unreadable", err);
		return null;
	}
}

/**
 * #4562
 * @param {string} sid
 */
function unitOf(sid) {
	/** @type {number[]} */
	let claimed = [];
	try {
		claimed = readClaimedIssues(sid);
	} catch (err) {
		logFailOpen("issue claims unreadable", err);
	}
	for (const issue of claimed) {
		const file = buildStateFile(issue);
		if (fs.existsSync(file)) return { issue, stateFile: file };
	}
	return { issue: claimed[0] ?? null, stateFile: null };
}

/** @param {string} raw */
function main(raw) {
	let payload;
	try {
		payload = asObject(JSON.parse(raw));
	} catch {
		return;
	}
	if (payload === null) return;
	const sid = payload.session_id;
	if (typeof sid !== "string" || !/^[\w-]+$/.test(sid)) return;
	if (isSubagentPayload(payload)) return;

	if (payload.hook_event_name === "PreCompact") {
		try {
			fs.writeFileSync(triggerFile(sid), String(payload.trigger ?? ""));
		} catch (err) {
			logFailOpen("trigger marker unwritable", err);
		}
		return;
	}
	if (
		payload.hook_event_name !== "SessionStart" ||
		payload.source !== "compact"
	)
		return;
	const output = afterCompaction(payload, sid);
	if (output) writeFd(1, JSON.stringify(envelope("SessionStart", output)));
}

if (require.main === module) {
	try {
		main(readFdAll(0).toString("utf8"));
	} catch (err) {
		logFailOpen("crashed", err);
	}
}
