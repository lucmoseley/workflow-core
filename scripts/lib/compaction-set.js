const path = require("node:path");
const { ignoreFailure } = require("./caught.js");
const { repoRoot } = require("./hook-block");
const { markersDir } = require("./marker-root");
const { readSeen, writeSeen } = require("./report-once");
const { buildLineRe } = require("./marker-line");
const { buildArbiterCommand } = require("./build-arbiter-command.js");
const { scriptPath } = require("./script-path.js");
const { HAND_OFF_SHAPE } = require("./hand-off.js");

const COMPACTIONS_PREFIX = ".session-ceiling-compactions-";
const PENDING_PREFIX = "pending:";

/** @param {string} sid */
const compactionSetFile = (sid) =>
	path.join(markersDir(repoRoot()), COMPACTIONS_PREFIX + sid);

/**
 * @param {string} sid
 * @param {string[]} keys
 * @returns {number}
 */
function recordCompactions(sid, keys) {
	const file = compactionSetFile(sid);
	const seen = readSeen(file);
	const before = [...seen].join("\n");
	for (const key of seen) if (key.startsWith(PENDING_PREFIX)) seen.delete(key);
	for (const key of keys) seen.add(key);
	if ([...seen].join("\n") !== before && !writeSeen(file, seen)) {
		ignoreFailure(() =>
			require("./arbiter-core").logError(
				"compaction-set",
				new Error(`unwritable: ${file}`),
			),
		);
	}
	return seen.size;
}

/** @param {string} sid */
function countCompactions(sid) {
	return readSeen(compactionSetFile(sid)).size;
}

const COMPACTIONS_MARKER = "Compactions";
/** @param {number} count @param {string} sid */
const buildCompactionsLine = (count, sid) =>
	`**${COMPACTIONS_MARKER}:** ${count} (session ${sid})`;
const COMPACTIONS_LINE_RE = buildLineRe(
	COMPACTIONS_MARKER,
	"(\\d+)(?:[ \\t]+\\(session ([^)\\s]+)\\))?",
	"gm",
	"(?:[-*+][ \\t]+)?`?",
);
/** @param {string} comment @param {string} sid */
const hasSessionCompactionsLine = (comment, sid) =>
	[...comment.matchAll(COMPACTIONS_LINE_RE)].some((m) => m[2] === sid);

/** @param {number} count */
function buildCompactionSentence(count) {
	const times = `${count.toLocaleString("en-GB")} time${count === 1 ? "" : "s"}`;
	return `This session has autocompacted ${times}.`;
}

// guess, workflow-core#4380
const COMPACTION_BACKSTOP = 10; // ruling:R7738-782

/** @param {number} count @param {string|null} command */
function buildCompactionNotice(count, command) {
	const carryOn = command
		? ` Once this one has handed off (send it any message if it has not), start a new session and type: ${command}`
		: "";
	return `${buildCompactionSentence(count)} Its memory of the conversation is now unreliable: carry the work on in a new session.${carryOn}`;
}

/** @param {string} sid */
const isAtBackstop = (sid) => countCompactions(sid) >= COMPACTION_BACKSTOP;

/** @param {number|null} issue */
const nameIssue = (issue) =>
	issue ? `issue #${issue}` : "the issue you are working";

/**
 * @param {number} count
 * @param {{issue: number|null, stateFile: string|null, command: string|null}} unit
 * @param {string} sid
 */
function buildBackstopAdvice(count, { issue, stateFile, command }, sid) {
	const theIssue = nameIssue(issue);
	const update = stateFile ? `, update the build state file ${stateFile}` : "";
	const release = issue
		? `, release the claim with \`${buildArbiterCommand`release-issue ${String(issue)}`}\``
		: "";
	const last = command ? ` give him \`${command}\` last,` : "";
	const reclaim = issue
		? ` re-claim with \`node ${scriptPath("claim-issue.js")} ${issue}\` if you released it, and`
		: "";
	return [
		`That is the backstop (${COMPACTION_BACKSTOP}): commit what exists${update}, comment the unfinished state on ${theIssue} as a hand-off block with a \`${buildCompactionsLine(count, sid)}\` line, leave it open${release}, and end.`,
		`Where the founder is replying in this session, open your next reply by telling him in plain words that it has compacted ${count} times, that its memory of the conversation is now unreliable and that the work should carry on in a new session. Put the open round or question in the hand-off, do the steps above,${last} start no new work and end the turn. If he tells you to carry on, or already has at an earlier backstop compaction, his word governs over every step here, now and at each later compaction:${reclaim} carry on.`,
		`The hand-off block:\n${HAND_OFF_SHAPE}`,
	].join("\n");
}

/**
 * @param {number} count
 * @param {{issue: number|null, stateFile: string|null, command: string|null}} unit
 * @param {string} sid
 */
function compactionAdvice(count, unit, sid) {
	if (count >= COMPACTION_BACKSTOP)
		return buildBackstopAdvice(count, unit, sid);
	const { issue, stateFile } = unit;
	const theIssue = nameIssue(issue);
	const state = stateFile ? `the build state file ${stateFile}, ` : "";
	return `Re-read ${state}${theIssue}, and \`git log\` and \`git diff\` of your own commits on it; where the compaction summary disagrees with them, the summary is only a hint. Carry on with the unit in flight, and start no new unit after it.`;
}

module.exports = {
	PENDING_PREFIX,
	recordCompactions,
	buildCompactionSentence,
	COMPACTION_BACKSTOP,
	compactionAdvice,
	buildCompactionNotice,
	countCompactions,
	isAtBackstop,
	COMPACTIONS_MARKER,
	COMPACTIONS_LINE_RE,
	buildCompactionsLine,
	hasSessionCompactionsLine,
};
