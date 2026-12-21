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
const {
	buildClaimText,
	buildCommentsCommand,
	measureRoom,
} = require("./lib/claim-text.mts");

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
		: answered("");
	const opening = `${recorded} Assigned #${n} to @me.\n${unparked.ok ? unparked.value : ""}\n`;
	io.out(opening);

	const parent = attempt(
		() => readParent(issue),
		(why) =>
			`#${n} is claimed, but its parent (${issue.parentPath}) could not be read (${why}).`,
	);
	const comments = attempt(
		() => require("./lib/issue-comments.mts").readIssueComments(repo, n),
		(why) =>
			`#${n}'s comments were not read, nor checked for a round answered on GitHub (${why}): read them with \`${buildCommentsCommand(issue)}\`, and record any answer with record-ruling.mts.`,
	);
	const read = comments.ok ? comments.value : [];
	const owed = attempt(
		() => oweGithubAnswer(n, read),
		(why) =>
			`#${n}'s comments were not checked for a round answered on GitHub (${why}): record any answer with record-ruling.mts.`,
	);

	const warnings = [unparked, parent, comments, owed].flatMap((a) =>
		a.ok ? [] : [a.warning],
	);
	const owedText = owed.ok ? owed.value : "";
	const room = measureRoom([
		opening,
		owedText,
		...warnings.map((w) => `${NAME}: ${w}\n`),
	]);
	io.out(
		buildClaimText(
			{ issue, parent: parent.ok ? parent.value : "unread", comments: read },
			room,
		) + owedText,
	);
	for (const w of warnings) io.warn(w);
	if (!parent.ok) process.exitCode = 1;
}

/**
 * @template T
 * @typedef {{ok: true, value: T} | {ok: false, warning: string}} Attempt
 */

/** @template T @param {T} value @returns {Attempt<T>} */
const answered = (value) => ({ ok: true, value });

/**
 * @template T
 * @param {() => T} act
 * @param {(why: string) => string} buildWarning
 * @returns {Attempt<T>}
 */
function attempt(act, buildWarning) {
	try {
		return answered(act());
	} catch (e) {
		return { ok: false, warning: buildWarning(parseErrLine(e)) };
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
	const debt = owed.githubDebt(n, comments, loadRegister(worktreeRoot()), {
		paid: owed.paidAt(),
		posted: require("./lib/posted-comments.mts").readPostedComments(),
	});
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
 * @returns {Attempt<string>}
 */
function unpark(repo, n) {
	const error = setParked(repo, n, false);
	return error
		? {
				ok: false,
				warning: `could not remove \`${PARKED_LABEL}\` from #${n} (${error}) — run \`gh issue edit ${n} --remove-label ${PARKED_LABEL}\`, or the refill loop keeps skipping it once you hand it on.`,
			}
		: answered(`Removed \`${PARKED_LABEL}\` from #${n}.\n`);
}

main();
