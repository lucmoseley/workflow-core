#!/usr/bin/env node

const {
	assignSelf,
	claimIfFree,
	readIssue,
	readParent,
	scriptIo,
} = require("./lib/tracker-ops.js");
const { exitWith, parseOrExit, usageRefusal } = require("./lib/cli-args");
const { scriptPath } = require("./lib/script-path.js");
const { parseIssueNumber } = require("./lib/issue-number.js");
const { parseErrLine } = require("./lib/gh.js");
const { PARKED_LABEL, setParked } = require("./lib/parked.js");
const { WATCH_CLOSED_LABEL } = require("./lib/watch-label.js");
const { fromEnv } = require("./lib/session-id.js");
const { BASH_OUTPUT_MAX_CHARS } = require("./lib/bash-output-cap.mts");
const { buildClaimText, commentsCommand } = require("./lib/claim-text.mts");

const NAME = "claim-issue";
/** @type {import("./lib/tracker-ops.js").ScriptIo} */
const io = scriptIo(NAME);
const USAGE = `usage: node ${scriptPath("claim-issue.js")} <issue-number>`;

function main() {
	const [arg] = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		min: 1,
		max: 1,
	}).positionals;
	const n = parseIssueNumber(arg);
	if (n === null || n < 1)
		return exitWith(usageRefusal(USAGE, `not an issue number: ${arg}`));

	const repo = io.trackerOrFail();

	const issue = readOpenIssue(repo, n);

	const recorded = recordClaim(n, fromEnv());

	const assignError = assignSelf(repo, n);
	if (assignError)
		io.fail(
			`${recorded} But assigning #${n} failed (${assignError}) — re-run to assign; the record expires with the session.`,
			1,
		);

	const unparked = issue.labels.includes(PARKED_LABEL)
		? unpark(repo, n)
		: { said: "", warning: "" };
	const opening = `${recorded} Assigned #${n} to @me.\n${unparked.said}\n`;
	const { parent, parentWarning } = readParentOrWarn(issue, n);
	const { comments, commentsWarning } = readCommentsOrWarn(issue, n);
	const owed = oweGithubAnswer(n, comments);

	const warnings = [unparked.warning, commentsWarning, parentWarning].filter(
		Boolean,
	);
	const stderrChars = warnings.reduce(
		(sum, w) => sum + `${NAME}: ${w}\n`.length,
		0,
	);
	const room =
		BASH_OUTPUT_MAX_CHARS - 1 - opening.length - owed.length - stderrChars;
	io.out(opening + buildClaimText({ issue, parent, comments }, room) + owed);
	for (const w of warnings) io.warn(w);
	if (parentWarning) process.exitCode = 1;
}

/**
 * @param {import("./lib/tracker-ops.js").Issue} issue
 * @param {number} n
 * @returns {{comments: import("./lib/issue-comments.mts").IssueComment[], commentsWarning: string}}
 */
function readCommentsOrWarn(issue, n) {
	const { readIssueComments } = require("./lib/issue-comments.mts");
	try {
		return { comments: readIssueComments(issue.repo, n), commentsWarning: "" };
	} catch (e) {
		return {
			comments: [],
			commentsWarning: `#${n}'s comments were not read, nor checked for a round answered on GitHub (${parseErrLine(e)}): read them with \`${commentsCommand(issue)}\`, and record any answer with record-ruling.mts.`,
		};
	}
}

/**
 * @param {number} n
 * @param {import("./lib/issue-comments.mts").IssueComment[]} comments
 * @returns {string}
 */
function oweGithubAnswer(n, comments) {
	const sid = fromEnv();
	if (!sid) return "";
	const owed = require("./lib/rulings-owed.mts");
	const { loadRegister } = require("./lib/rulings.mts");
	const { worktreeRoot } = require("./lib/host-root.js");
	const debt = owed.githubDebt(
		n,
		comments,
		loadRegister(worktreeRoot()),
		owed.paidAt(),
	);
	if (!debt) return "";
	owed.addDebt(sid, debt);
	return `\n#${n} holds a round answered on GitHub (${debt.source}), and no rulings-register entry records it. Read the answer, and record it before this turn ends: \`node ${scriptPath("record-ruling.mts")} ${n} --question <q> …\`, or \`--none "<why>"\` where it rules nothing.\n`;
}

/**
 * @param {string} repo
 * @param {number} n
 * @returns {import("./lib/tracker-ops.js").Issue}
 */
function readOpenIssue(repo, n) {
	let issue;
	try {
		issue = readIssue(repo, n);
	} catch (e) {
		io.fail(`could not read #${n} from ${repo} (${parseErrLine(e)})`, 1);
	}
	if (issue.isPullRequest) io.fail(`#${n} is a pull request, not an issue.`, 1);
	if (issue.state !== "open")
		io.fail(
			`#${n} is ${issue.state} — nothing to claim. Nothing written.${
				issue.labels.includes(WATCH_CLOSED_LABEL)
					? ` It is a closed watch: judge its gate unclaimed, and on met reopen it (gh issue reopen ${n}) before claiming.`
					: ""
			}`,
			1,
		);
	return issue;
}

/**
 * @param {number} n
 * @param {string | null} sessionId
 * @returns {string}
 */
function recordClaim(n, sessionId) {
	if (!sessionId)
		return "No session id (CLAUDE_CODE_SESSION_ID is unset), so no arbiter record was written — assigned only.";
	const r = claimIfFree(n, sessionId);
	if (r.status === "held") {
		const who = r.names?.get(String(r.holder.sessionId));
		io.fail(
			`#${n} is held by live session ${r.holder.sessionId}${who ? ` (${who})` : ""}, claimed ${r.holder.claimedAt}. Nothing written — take other work, or escalate a frozen holder.`,
			1,
		);
	}
	if (r.status === "busy")
		io.fail(
			`another claim on #${n} held the arbiter's lock past its wait. Nothing written — re-run.`,
			1,
		);
	if (r.status === "unreadable")
		io.fail(`${r.why}. Nothing written — a claim is never taken on doubt.`, 1);
	if (r.status !== "claimed" && r.status !== "reclaimed")
		io.fail(`the arbiter would not record #${n} (${r.status}).`, 1);
	return r.status === "claimed"
		? `Recorded the arbiter claim for session ${sessionId}.`
		: `Already held by this session (${sessionId}) since ${r.record.claimedAt}; no second record.`;
}

/**
 * @param {string} repo
 * @param {number} n
 * @returns {{said: string, warning: string}}
 */
function unpark(repo, n) {
	const error = setParked(repo, n, false);
	return error
		? {
				said: "",
				warning: `could not remove \`${PARKED_LABEL}\` from #${n} (${error}) — run \`gh issue edit ${n} --remove-label ${PARKED_LABEL}\`, or the refill loop keeps skipping it once you hand it on.`,
			}
		: { said: `Removed \`${PARKED_LABEL}\` from #${n}.\n`, warning: "" };
}

/**
 * @param {import("./lib/tracker-ops.js").Issue} issue
 * @param {number} n
 * @returns {{parent: import("./lib/claim-text.mts").ClaimRead["parent"], parentWarning: string}}
 */
function readParentOrWarn(issue, n) {
	try {
		return { parent: readParent(issue), parentWarning: "" };
	} catch (e) {
		return {
			parent: "unread",
			parentWarning: `#${n} is claimed, but its parent (${issue.parentPath}) could not be read (${parseErrLine(e)}).`,
		};
	}
}

main();
