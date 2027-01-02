#!/usr/bin/env node
const fs = require("node:fs");
const { scriptPath } = require("./lib/script-path.js");
const { now } = require("./lib/clock.js");
const { noop } = require("./lib/noop.js");
const { worktreeRoot } = require("./lib/host-root.js");
const { buildLineRe, hasLine } = require("./lib/marker-line.js");
const { writeFd } = require("./lib/write-fd.js");
const { parseCitations } = require("./lib/cited-issues.js");
const issueBody = require("./issue-body.js");
const { parseErrLine, gh } = require("./lib/gh.js");
const outstandingLine = require("./lib/outstanding-line.js");
const { unmetCriteria } = require("./lib/ticket-criteria.js");
const { waivedCheckRefusal } = require("./lib/waived-followups.mts");
const { ticketedRefusal } = require("./lib/ticketed-tags.js");
const { citedLimitRefusal } = require("./lib/cited-limits.mts");
const { openChildrenRefusal } = require("./lib/open-children.js");
const { isOpenChild, readSubIssues } = require("./lib/issue-tree.js");
const {
	CONTAINER,
	TRIAGE,
	buildRetagArgs,
	buildTriageReason,
	hasOpenChild,
} = require("./lib/container-retag.mts");
const { readCensusRefusal } = require("./lib/census-close.js");
const {
	hasUnlandedLine,
	readUnlandedRefusal,
} = require("./lib/unlanded-commits.js");
const {
	alreadyCommented,
	isCardOwnIssue,
	readIssue,
	readParent,
	releaseCleanFileClaims,
	releaseOwnClaim,
	scriptIo,
} = require("./lib/tracker-ops.js");
const { recordOwnAct } = require("./lib/own-acts.js");
const {
	closeEventsOf,
	parseCloseReason,
	isNotAClass,
	keyText,
	parseSubsystemLine,
} = require("./lib/findings-log.mts");
const { hostFindingsStore } = require("./lib/findings-log-store.mts");
const {
	buildFindingsRefusal,
	hasRecordMention,
	readTicketComments,
} = require("./lib/review-findings.js");
const {
	buildCompactionsLine,
	COMPACTIONS_MARKER,
	countCompactions,
	hasSessionCompactionsLine,
} = require("./lib/compaction-set.js");
const { caught } = require("./lib/caught.js");
const { withGitReadMemo } = require("./lib/git-read-memo.js");
const {
	buildRefusalReport,
	describeNotRun,
} = require("./lib/refusal-report.mts");
const { requireKey } = require("./lib/workflow-core-config.js");
const { decisionMarks, isDecisionTicket } = require("./lib/decision-labels.js");
const { guessRefusal } = require("./lib/values-guesses.js");
const {
	conditionsRefusal,
	buildGitTouchReader,
} = require("./lib/close-conditions.mts");
const { fromEnv: sessionFromEnv } = require("./lib/session-id.js");
const { parseIssueNumber } = require("./lib/issue-number.js");
const {
	buildNamedGatesText,
	readNamedGates,
} = require("./lib/named-gates.mts");

const USAGE = `usage: node ${scriptPath("resolve-ticket.js")} <n> --comment-file F|- [--decision "<gist>"] [--reason completed|"not planned"]`;

const REASONS = ["completed", "not planned"];

/** @type {import("./lib/tracker-ops.js").ScriptIo} */
const base = scriptIo("resolve-ticket");
const report = buildRefusalReport("resolve-ticket");
/** @type {import("./lib/tracker-ops.js").ScriptIo} */
const io = {
	...base,
	out: (text) => base.out(report.keep(text)),
	warn: (text) => {
		report.keep(`${text}\n`);
		base.warn(text);
	},
};

const FLAGS = ["--comment-file", "--decision", "--reason"];

/** @type {number[]} */
const refusedCodes = [];

/** @param {string} text @param {1 | 2} [code] */
function refuse(text, code = 2) {
	io.warn(text);
	refusedCodes.push(code);
}

const readRegister = () =>
	require("./lib/rulings.mts").loadRegister(worktreeRoot());

/** @param {string} what @param {string} why */
const printNotRun = (what, why) => io.warn(describeNotRun(what, why));

const TICKET_CHECKS = "every check of the ticket's state";

/** @type {() => never} */
const failRefused = () => {
	const count = refusedCodes.length;
	io.warn(
		`${count === 1 ? "the fault above refuses" : `the ${count} faults above refuse`} this close. Nothing written.`,
	);
	return io.fail(report.save(), Math.max(...refusedCodes));
};

/** @type {(text: string, code: 1 | 2) => never} */
const refuseUnread = (text, code) => {
	refuse(text, code);
	printNotRun(TICKET_CHECKS, "the ticket could not be judged");
	return failRefused();
};

/**
 * @typedef {{n?: number, commentFile?: string, decision?: string,
 *   reason: string}} Args
 */

// cli-args-exempt: workflow-core#5540
/** @param {string[]} argv */
function parseArgs(argv) {
	/** @type {Args} */
	const a = { reason: "completed" };
	let i = 0;
	for (let arg = argv[i]; arg !== undefined; arg = argv[++i]) {
		const n = parseIssueNumber(arg);
		if (n !== null && a.n === undefined) {
			a.n = n;
			continue;
		}
		if (!FLAGS.includes(arg))
			io.fail(`unexpected argument '${arg}'. ${USAGE}`, 2);
		const value = argv[++i];
		if (value === undefined) io.fail(`${arg} takes a value. ${USAGE}`, 2);
		if (arg === "--comment-file") a.commentFile = value;
		else if (arg === "--reason") a.reason = value;
		else a.decision = value;
	}
	return requireArgs(a);
}

/** @param {Args} a */
function requireArgs(a) {
	if (a.n === undefined) io.fail(`an issue number is required. ${USAGE}`, 2);
	if (a.commentFile === undefined)
		io.fail(
			`--comment-file is required — a file, or - for standard input. ${USAGE}`,
			2,
		);
	if (!REASONS.includes(a.reason))
		io.fail(`--reason is completed or "not planned", not '${a.reason}'.`, 2);
	return /** @type {Args & {n: number, commentFile: string}} */ (a);
}

/** @param {string} file */
function readComment(file) {
	try {
		return fs.readFileSync(file === "-" ? 0 : file, "utf8");
	} catch (e) {
		const { code, message } = caught(e);
		return io.fail(
			`could not read the comment from ${file} (${code ?? message}).`,
			2,
		);
	}
}

/**
 * @param {string} repo
 * @param {number} map
 * @param {number} n
 * @param {string} decision
 */
function appendMapLine(repo, map, n, decision) {
	const argv = [
		"append-decision",
		String(map),
		"--child",
		String(n),
		"--gist",
		decision,
		"--repo",
		repo,
	];
	try {
		return issueBody.main(argv);
	} catch (e) {
		writeFd(2, `${caught(e).message}\n`);
		return 1;
	}
}

/** @typedef {import("./lib/tracker-ops.js").Issue} Issue */

const ANSWERED_ROUND_LINE = /\banswered Round\b/;
const ROUND_ANSWER = /\bQ\d+[^\S\r\n]*\([A-Z]\)/g;
const CITATION_ROUND_GAP = /^(?:'s)?[^\S\r\n]+$/;
const REGISTER_CITED = /\bR[1-9]\d*\b|^[ \t]*\**Rulings:\**[ \t]*none\b/m;

/**
 * workflow-core#7791
 * @param {string} comment
 * @param {number} n
 */
function recordsAnsweredRound(comment, n) {
	if (ANSWERED_ROUND_LINE.test(comment)) return true;
	const citations = parseCitations(comment);
	return [...comment.matchAll(ROUND_ANSWER)].some(({ index }) => {
		const cited = citations.find(
			(c) =>
				c.end <= index && CITATION_ROUND_GAP.test(comment.slice(c.end, index)),
		);
		return !cited || cited.n === n;
	});
}

/**
 * @param {string} comment
 * @param {number} n
 * @param {boolean} notPlanned
 */
function checkComment(comment, n, notPlanned) {
	if (!comment.trim()) {
		refuse("the comment is empty.");
		printNotRun("the comment's line checks", "there is no line to read");
		return;
	}
	if (!hasLine(comment, "Bound", "\\S"))
		refuse(
			"the comment has no **Bound:** line, or an empty one — say on that line what you read in full and what you only sampled or cited.",
		);
	if (recordsAnsweredRound(comment, n) && !REGISTER_CITED.test(comment))
		refuse(
			`the comment records an answered round but cites no rulings-register entry. Record each answered question first (\`node ${scriptPath("record-ruling.mts")} <n> --question <q> …\`, or \`--none "<why>"\` where the answer rules nothing), then name the entry ids it wrote in the comment; where every answer ruled nothing, say so on a \`Rulings: none — keys checked: <key>, …\` line.`,
		);
	const ticketed = ticketedRefusal(comment);
	if (ticketed)
		refuse(
			`the comment is a whole-spec review that tickets a finding naming no exception:\n${ticketed}`,
		);
	const cited = citedLimitRefusal(comment, readRegister);
	if (cited) refuse(`the comment carries ${cited}`);
	if (notPlanned) return;
	if (!hasLine(comment, "Values", "\\S"))
		refuse(
			'the comment has no **Values:** line, or an empty one — list on it each value the comment relies on that is house or untraced, "**Values:** <value> — house: #<the ruling that made it a house decision>; <value> — untraced", or "**Values:** none". A sourced value is not listed; its source stays inline. Only a --reason "not planned" close is exempt.',
		);
	if (!hasLine(comment, "Practice", "\\S"))
		refuse(
			'the comment has no **Practice:** line, or an empty one — declare the Leading practice call in one of four forms: "**Practice:** ran — <note>", "**Practice:** covered — <note>, <Researched date>", "**Practice:** skipped — <exempt kind>", or "**Practice:** none-fits — nearest <craft>". Only a --reason "not planned" close is exempt.',
		);
	if (
		outstandingLine.hasSha(comment) &&
		!hasLine(comment, "Door", "(two|one)-way\\b")
	)
		refuse(
			'the comment names a commit sha but has no **Door:** line reading two-way or one-way — "**Door:** two-way — <what undoing it takes>", or "**Door:** one-way — <which entry on the one-way list in docs/agents/issue-tracker.md>; <what undoing it takes, or that it cannot be undone>". Only a --reason "not planned" close is exempt.',
		);
}

const REPLY_SKIP = buildLineRe(
	"Practice",
	"skipped\\b[^\\n]*\\ba reply that only answers a question",
	"im",
);

/**
 * @param {string} comment
 * @param {Issue} issue
 */
function checkPracticeKind(comment, issue) {
	if (isDecisionTicket(issue.labels) && REPLY_SKIP.test(comment))
		refuse(
			`#${issue.number} is a decision ticket (${decisionMarks(issue.labels).join(", ")}), and its **Practice:** line declares "skipped — a reply that only answers a question". A decision ticket's resolution is a decision, not a reply: run the research pass ("**Practice:** ran — <note>"), cite a current note ("**Practice:** covered — <note>, <Researched date>"), or name another exempt kind that fits.`,
		);
}

/**
 * @param {string} comment
 * @param {Issue} issue
 */
function checkValuesGuesses(comment, issue) {
	const refusal = guessRefusal(issue.number, issue.labels, comment);
	if (refusal) refuse(refusal);
}

/**
 * @param {string} comment
 * @param {Issue} issue
 * @param {string} repo
 */
function checkConditions(comment, issue, repo) {
	const refusal = conditionsRefusal(issue.number, issue.body, comment, {
		readTouch: buildGitTouchReader(worktreeRoot()),
		tracker: repo,
		readRulingIds: () => readRegister().entries.map((entry) => entry.id),
	});
	if (refusal) refuse(refusal);
}

function readTracker() {
	try {
		return requireKey("tracker");
	} catch (e) {
		return refuseUnread(caught(e).message, 2);
	}
}

/**
 * @param {string} repo
 * @param {number} n
 * @returns {Issue}
 */
function readIssueOrFail(repo, n) {
	let issue;
	try {
		issue = readIssue(repo, n);
	} catch (e) {
		return refuseUnread(
			`could not read #${n} from ${repo} (${parseErrLine(e)}).`,
			1,
		);
	}
	if (issue.isPullRequest)
		refuseUnread(`#${n} is a pull request, not an issue.`, 2);
	return issue;
}

/**
 * @param {Issue} issue
 * @param {number} n
 */
function checkCompletable(issue, n) {
	if (isCardOwnIssue(issue))
		refuse(
			`#${n} is roadmap card ${issue.title.split(" — ")[0]}'s own issue: close it with /card-close ${n}, which marks the card done first — or, abandoning it, re-run with --reason "not planned".`,
		);

	const unmet = unmetCriteria(issue.body);
	if (unmet.length > 0)
		refuse(
			`#${n} has ${unmet.length} unticked acceptance criteri${unmet.length === 1 ? "on" : "a"} with no **waived:** note:\n${unmet.map((i) => `  - [ ] ${i.text}`).join("\n")}\nTick each one you verified (issue-body.js tick), or annotate it **waived:** <why>.`,
		);
}

/**
 * @param {Issue} issue
 * @param {string} repo
 */
function checkWaivedFollowups(issue, repo) {
	const { refusal, unchecked, cited } = waivedCheckRefusal(
		issue.number,
		issue.body,
		(m) => readIssue(repo, m),
	);
	for (const note of [...unchecked, ...cited])
		io.out(`#${issue.number}: Waived check line unchecked — ${note}.\n`);
	if (refusal) refuse(refusal);
}

/**
 * @param {string} repo
 * @param {number} n
 */
function checkNoOpenChild(repo, n) {
	let kids;
	try {
		kids = readSubIssues(n, repo);
	} catch (e) {
		refuse(`could not read #${n}'s sub-issues (${parseErrLine(e)}).`, 1);
		return;
	}
	const refusal = openChildrenRefusal(
		String(n),
		`https://github.com/${repo}/issues/`,
		kids.map((k) => ({
			number: String(k.number),
			title: String(k.title),
			url: String(k.html_url),
			open: isOpenChild(k),
		})),
	);
	if (refusal) refuse(refusal);
}

/**
 * @param {Issue} issue
 * @param {number} n
 * @returns {() => void}
 */
function checkCensus(issue, n) {
	return checkRefusal("census", n, () =>
		readCensusRefusal(worktreeRoot(), n, { since: issue.createdAt }),
	);
}

/**
 * @param {string} comment
 * @param {number} n
 */
function checkLanded(comment, n) {
	if (hasUnlandedLine(comment)) return;
	checkRefusal("landing", n, () =>
		readUnlandedRefusal(worktreeRoot(), n, comment),
	);
}

/**
 * @param {string} comment
 * @param {string} repo
 * @param {number} n
 */
function checkFindings(comment, repo, n) {
	if (!hasRecordMention(comment)) return;
	checkRefusal("review record", n, () => ({
		refusal: buildFindingsRefusal(
			n,
			readTicketComments(repo, n),
			comment,
			worktreeRoot(),
		),
	}));
}

/**
 * @param {string} comment
 * @param {Issue} issue
 */
function checkNotAClass(comment, issue) {
	if (isNotAClass(comment) && parseSubsystemLine(issue.body) === undefined)
		refuse(
			`the comment carries a **Not a class:** line, but #${issue.number} is no class ticket: its body has no **Subsystem:** line. Drop the line.`,
		);
}

/**
 * @param {string} repo
 * @param {Issue} issue
 * @param {string} reason
 * @param {string} comment
 */
function recordFindingsClose(repo, issue, reason, comment) {
	const events = closeEventsOf(issue.body, {
		ticket: issue.number,
		reason: parseCloseReason(reason),
		time: new Date(now()).toISOString(),
		notAClass: isNotAClass(comment),
	});
	if (events.length === 0) return;
	try {
		hostFindingsStore(repo).transact(now(), (_events, append) => {
			for (const e of events) append(e);
		});
		io.out(
			`#${issue.number}: the findings log records its close, ${reason}, for ${events.map((e) => `\`${keyText(e)}\``).join(", ")}.\n`,
		);
	} catch (e) {
		io.out(
			`#${issue.number}: the findings log's close was not recorded (${caught(e).message.split("\n")[0]}); node ${scriptPath("findings-log.mts")} digest records it from the tracker.\n`,
		);
	}
}

/**
 * @param {string} check
 * @param {number} n
 * @param {() => import("./lib/issue-close.js").Refusal} judge
 * @returns {() => void}
 */
function checkRefusal(check, n, judge) {
	let read;
	try {
		read = judge();
	} catch (e) {
		// workflow-core#1876 workflow-core#3101
		io.out(
			`#${n}: ${check} check skipped — ${caught(e).message.split("\n")[0]}.\n`,
		);
		return noop;
	}
	const { refusal, onPass = noop } = read;
	if (!refusal) return onPass;
	refuse(refusal);
	return noop;
}

/**
 * @param {string} comment
 * @param {string} repo
 * @param {number} n
 */
function checkOutstanding(comment, repo, n) {
	const verdict = outstandingLine.judge(comment, {
		grammar: "outstanding",
		tracker: repo,
		self: n,
	});
	for (const note of verdict.unchecked)
		io.out(`#${n}: Outstanding open-check skipped — ${note}.\n`);
	if (!verdict.ok)
		refuse(
			`the comment's **Outstanding:** line does not pass:\n${outstandingLine.buildRefusalText(verdict)} Only a --reason "not planned" close is exempt.`,
		);
}

/**
 * @param {Issue} issue
 * @param {number} n
 * @returns {Issue | null}
 */
function readParentOrRefuse(issue, n) {
	try {
		return readParent(issue);
	} catch (e) {
		refuse(
			`could not read #${n}'s parent (${issue.parentPath}) (${parseErrLine(e)}).`,
			1,
		);
		printNotRun("the map's checks", "they read that parent");
		return null;
	}
}

/**
 * @param {Issue | null} parent
 * @param {number} n
 * @param {string | undefined} decision
 * @returns {Issue | null}
 */
function checkMap(parent, n, decision) {
	if (!parent?.labels.includes("wayfinder:map")) return null;
	if (!decision)
		refuse(
			`#${n}'s parent #${parent.number} is a map, so --decision "<one-line gist>" is required for its Decisions so far.`,
		);
	else if (decision.includes("\n"))
		refuse("--decision spans more than one line.");
	if (!/^##\s+decisions so far\s*$/im.test(parent.body))
		refuse(
			`map #${parent.number} has no '## Decisions so far' section — add it to the map by hand, then re-run.`,
			1,
		);
	return parent;
}

/**
 * @param {string} comment
 * @param {Issue} issue
 */
function withCompactionsLine(comment, issue) {
	if (!issue.labels.includes("kind:ticket")) return comment;
	const sid = sessionFromEnv();
	if (!sid) {
		io.out(
			`No session id (CLAUDE_CODE_SESSION_ID is unset), so #${issue.number}'s comment carries no **${COMPACTIONS_MARKER}:** line.\n`,
		);
		return comment;
	}
	if (hasSessionCompactionsLine(comment, sid)) return comment;
	return `${comment.trimEnd()}\n\n${buildCompactionsLine(countCompactions(sid), sid)}\n`;
}

/**
 * @param {string} repo
 * @param {number} n
 * @param {string} comment
 */
function postCommentOnce(repo, n, comment) {
	let posted;
	try {
		posted = alreadyCommented(repo, n, comment);
	} catch (e) {
		io.fail(
			`could not read #${n}'s comments to rule out a second post (${parseErrLine(e)}). Nothing written — re-run.`,
			1,
		);
	}
	if (posted) {
		io.out(
			`#${n}: your latest comment is this one already — not posted again.\n`,
		);
		return;
	}
	try {
		gh(["issue", "comment", String(n), "--repo", repo, "--body-file", "-"], {
			input: comment,
			stdio: ["pipe", "pipe", "pipe"],
		});
	} catch (e) {
		io.fail(
			`posting the comment on #${n} failed (${parseErrLine(e)}). Nothing else written — re-run; a comment that landed anyway is not posted twice.`,
			1,
		);
	}
	io.out(`#${n}: comment posted.\n`);
}

/**
 * @param {string} repo
 * @param {number} n
 * @param {string} reason
 */
function closeOrFail(repo, n, reason) {
	let state;
	try {
		gh(["issue", "close", String(n), "--repo", repo, "--reason", reason]);
		state = readIssue(repo, n).state;
	} catch (e) {
		io.fail(
			`the comment is on #${n}, but closing it failed or could not be read back (${parseErrLine(e)}). Re-run to finish.`,
			1,
		);
	}
	if (state !== "closed")
		io.fail(
			`gh closed #${n} without error, but it reads back as ${state}. Re-run to finish.`,
			1,
		);
	io.out(`#${n}: closed as ${reason}.\n`);
}

/**
 * @param {Issue} issue
 * @param {Issue | null} parent
 * @param {string} repo
 * @returns {0 | 1}
 */
function retireParentContainer(issue, parent, repo) {
	if (!parent?.labels.includes(CONTAINER)) return 0;
	if (!parent.repo) {
		io.warn(
			`parent #${parent.number} is ${CONTAINER}, but its repo could not be read, so it was not retagged; the refill loop's container sweep or the next session start retags it.`,
		);
		return 1;
	}
	const retag = buildRetagArgs(parent.number, CONTAINER, TRIAGE, parent.repo);
	try {
		const kids = readSubIssues(parent.number, parent.repo);
		if (hasOpenChild(kids, { repo, number: issue.number })) return 0;
		gh(retag);
	} catch (e) {
		io.warn(
			`parent #${parent.number} may have no open child left, but it stays ${CONTAINER} (${parseErrLine(e)}). Once none is open: gh ${retag.join(" ")}`,
		);
		return 1;
	}
	io.out(
		`parent #${parent.number}: ${CONTAINER} → ${TRIAGE} — ${buildTriageReason(parent.number, parent.labels)}\n`,
	);
	return 0;
}

/**
 * @param {string} repo
 * @param {Issue} issue
 * @param {Issue | null} parent
 */
function reportNamedGates(repo, issue, parent) {
	try {
		io.out(
			buildNamedGatesText(
				issue.number,
				readNamedGates(repo, { issue, parent }),
			),
		);
	} catch (e) {
		io.warn(
			`#${issue.number} is closed, but the open gated issues it names were not read (${parseErrLine(e)}); the refill loop's gate sweep queues their re-judging on its next pass, bar a date gate only the parent's body names that it has already queued.`,
		);
	}
}

/**
 * @param {string} comment
 * @param {Issue} issue
 * @param {string} repo
 * @param {number} n
 * @returns {() => void}
 */
function checkCompletion(comment, issue, repo, n) {
	const isOpen = issue.state !== "closed";
	if (comment.trim()) {
		checkPracticeKind(comment, issue);
		checkValuesGuesses(comment, issue);
		checkConditions(comment, issue, repo);
		if (isOpen) checkOutstanding(comment, repo, n);
	}
	checkCompletable(issue, n);
	const onCensusPass = checkCensus(issue, n);
	checkLanded(comment, n);
	if (isOpen) checkWaivedFollowups(issue, repo);
	return onCensusPass;
}

function main() {
	const a = parseArgs(process.argv.slice(2));
	const { n } = a;
	const notPlanned = a.reason === "not planned";

	const comment = readComment(a.commentFile);
	checkComment(comment, n, notPlanned);

	const repo = readTracker();

	const issue = readIssueOrFail(repo, n);

	if (issue.state !== "closed") {
		checkNoOpenChild(repo, n);
		checkFindings(comment, repo, n);
		checkNotAClass(comment, issue);
	}

	const onCensusPass = notPlanned
		? noop
		: checkCompletion(comment, issue, repo, n);

	const decision = a.decision && issueBody.decisionGist(n, a.decision);
	const parent = readParentOrRefuse(issue, n);
	const map = checkMap(parent, n, decision);
	if (refusedCodes.length > 0) failRefused();

	if (issue.state === "closed") {
		io.out(`#${n} is already closed — comment and close skipped.\n`);
	} else {
		postCommentOnce(repo, n, withCompactionsLine(comment, issue));
		closeOrFail(repo, n, a.reason);
		onCensusPass();
		recordOwnAct("close", repo, n);
		recordFindingsClose(repo, issue, a.reason, comment);
	}

	reportNamedGates(repo, issue, parent);
	let code = retireParentContainer(issue, parent, repo);
	if (releaseOwnClaim(io, n) !== 0) code = 1;
	if (releaseCleanFileClaims(io) !== 0) code = 1;

	if (map) {
		if (
			appendMapLine(repo, map.number, n, /** @type {string} */ (decision)) !== 0
		)
			code = 1;
	} else if (decision) {
		io.out(
			`#${n} has no map parent, so --decision was not written anywhere.\n`,
		);
	}
	// process.exit can cut a pending stdout write on a pipe short: https://nodejs.org/api/process.html#processexit
	process.exitCode = code;
}

withGitReadMemo(main);
