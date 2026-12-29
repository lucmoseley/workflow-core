const {
	deny,
	open,
	ruleOrFallback,
	walkVerdict,
} = require("./guard-verdict.js");
const { ISSUE_VALUE_FLAGS, issueWord } = require("./gh-issue-ref.js");
const { ghRuns, parseCommand } = require("./shell-parse.js");
const { literal, scanFlags } = require("./shell-words.js");
const { requiredGroup } = require("./regex-group.mts");
const { repoSlug } = require("./workflow-core-config.js");
const { ENTRY_BUDGET_MS } = require("./hook-deadline.js");
const { trimEndRun } = require("./trim-run.mts");
const { asObject } = require("./json-shape.mts");
const { caught } = require("./caught.js");

/**
 * @typedef {import("./guard-verdict.js").Echoed} Echoed
 * @typedef {{ refusal: string, onPass?: () => void }} Refusal
 * @typedef {Refusal | { outOfBudget: true }} RefusalRead
 * @typedef {object} ClosePorts
 * @property {(args: string[], timeoutMs: number) => string} gh
 * @property {() => number} now
 * @property {() => string | undefined} tracker
 * @property {(n: number, since: string, timeoutMs: number,
 *  tree: string) => RefusalRead} census
 * @property {(n: number, comment: string, timeoutMs: number,
 *  tree: string) => RefusalRead} landing
 * @typedef {import("./kit-context.js").KitContext & ClosePorts
 *  & Pick<import("./core-contract.js").CoreContext, "tree">} CloseContext
 * @typedef {import("./shell-parse.js").Command} Command
 * @typedef {import("./shell-parse.js").Parsed} Parsed
 * @typedef {import("./core-contract.js").CoreDecision} CoreDecision
 * @typedef {import("./shell-words.js").GhRepo} GhRepo
 */

const BUDGET_MS = ENTRY_BUDGET_MS.PreToolUse;
// guess, workflow-core#2798
const CALL_MS = 4000;
// guess, workflow-core#2798
const MIN_CALL_MS = 1000;
// guess, workflow-core#5943
const CENSUS_CALL_MS = 15_000;

const ROADMAP = "docs/reference-roadmap.html";

// guess, workflow-core#2798
const TITLE_EXCERPT_CHARS = 40;

const SPACE = "[ \\t\\n\\v\\f\\r]";

// lucmoseley/mantahostels#220
const CARD_TITLE_RE = /^([a-z0-9][a-z0-9-]*) — /;
const LOOSE_CARD_TITLE_RE = new RegExp(
	`^${SPACE}*[A-Za-z0-9._-]+${SPACE}+[—–-]${SPACE}`,
);

const CRITERIA_HEADING_RE = new RegExp(
	`(^|\\n)${SPACE}{0,3}#+${SPACE}+acceptance`,
);

/**
 * @typedef {object} Issue
 * @property {Record<string, unknown> | undefined} data
 * @typedef {object} Run
 * @property {Parsed} parsed
 * @property {CloseContext} ctx
 * @property {number} start
 * @property {string} fetched
 * @property {Issue | null} issue
 * @property {(() => void)[]} passSteps
 * @typedef {object} Close
 * @property {Echoed} echoed
 * @property {string} issue
 * @property {boolean} hasReason
 * @property {string} reason
 * @property {boolean} reasonHidden
 * @property {string} repo
 * @property {boolean} repoHidden
 * @property {string} comment
 * @property {boolean} commentHidden
 */

/**
 * @param {string} command
 * @param {CloseContext} ctx
 * @returns {CoreDecision | null}
 */
function decide(command, ctx) {
	/** @type {Run} */
	const run = {
		parsed: parseCommand(command, ctx.vars),
		ctx,
		start: ctx.now(),
		fetched: "",
		issue: null,
		passSteps: [],
	};
	const verdict =
		walkVerdict(run.parsed, (cmd) => judge(run, cmd), {
			...ctx,
			judged: (cmd) =>
				ghRuns(cmd).some(
					({ gh }) => gh.args[0] === "issue" && gh.args[1] === "close",
				),
		}) ?? null;
	// workflow-core#8253
	return verdict === null && run.passSteps.length > 0
		? { passSteps: run.passSteps }
		: verdict;
}

/**
 * @param {Run} run
 * @param {number} [cap]
 */
const callBudget = (run, cap = CALL_MS) =>
	Math.min(cap, BUDGET_MS - (run.ctx.now() - run.start));

/**
 * @param {Run} run
 * @param {Command} cmd
 */
function judge(run, cmd) {
	for (const { gh, segment } of ghRuns(cmd)) {
		const [sub, verb] = gh.args;
		if (sub === "issue" && verb === "close")
			judgeClose(
				run,
				scanClose(
					run,
					{ segment, spans: cmd.spans },
					gh.args.slice(2),
					gh.repo,
				),
			);
	}
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function judgeClose(run, close) {
	const notPlanned = abandoned(run, close);

	if (!close.issue) return;
	if (!/^[0-9]+$/.test(close.issue))
		open(
			run.ctx,
			"could not read the issue number from a gh issue close — close allowed unchecked",
		);
	if (close.repoHidden)
		open(
			run.ctx,
			"could not read the --repo value of a gh issue close — close allowed unchecked",
		);

	if (!notPlanned && !elsewhere(run, close)) judgeCard(run, close);
	if (!skipsHiddenComment(run, close, "TICKETED tags and cited limits")) {
		judgeTicketedTags(run, close);
		judgeCitedLimits(run, close);
	}
	judgeChildren(run, close, notPlanned);
	if (notPlanned) return;
	const criteriaRead = judgeCriteria(run, close);
	if (criteriaRead) judgeWaivedFollowups(run, close);
	judgeOutstanding(run, close);
	judgeLanding(run, close);
	judgeCensus(run, close);
	if (!criteriaRead)
		run.ctx.log(
			`could not read ${close.repo}#${close.issue} — acceptance criteria unchecked`,
		);
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function abandoned(run, close) {
	if (!close.hasReason) return false;
	return close.reasonHidden
		? /not[\s\S]planned/.test(run.parsed.subject.toLowerCase())
		: /^not[\s\S]planned$/.test(close.reason.toLowerCase());
}

/**
 * @param {Close} close
 * @param {string} text
 * @param {boolean} known
 */
const readReason = (close, text, known) => {
	close.hasReason = true;
	close.reason = text;
	close.reasonHidden = !known;
};

/**
 * @param {Close} close
 * @param {string} text
 * @param {boolean} known
 */
const readRepo = (close, text, known) => {
	close.repo = text;
	close.repoHidden = !known;
};

/**
 * @param {Close} close
 * @param {string} text
 * @param {boolean} known
 */
const readComment = (close, text, known) => {
	close.comment = text;
	close.commentHidden = !known;
};

const CLOSE_READS = new Map([
	["-r", readReason],
	["--reason", readReason],
	["-R", readRepo],
	["--repo", readRepo],
	["-c", readComment],
	["--comment", readComment],
]);

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string[]} words
 * @param {GhRepo | null} repo
 * @returns {Close}
 */
function scanClose(run, echoed, words, repo) {
	/** @type {Close} */
	const close = {
		echoed,
		issue: "",
		hasReason: false,
		reason: "",
		reasonHidden: false,
		repo: repo?.known ? repo.text : "",
		repoHidden: repo !== null && !repo.known,
		comment: "",
		commentHidden: false,
	};
	let urlRepo = "";
	scanFlags(ISSUE_VALUE_FLAGS.close, words, (kind, { name, value }) => {
		const { text, known } = literal(value, run.parsed.spans);
		if (kind === "arg" && !close.issue) {
			const ref = issueWord(value, run.parsed.spans);
			close.issue = ref?.number ?? text.replace(/^\\/, "").replace(/^#/, "");
			urlRepo = ref?.repo ?? "";
		} else if (kind === "opt") CLOSE_READS.get(name)?.(close, text, known);
		else if (kind === "dangling" && (name === "-r" || name === "--reason")) {
			close.hasReason = true;
			close.reasonHidden = true;
		}
	});
	if (urlRepo) readRepo(close, urlRepo, true);
	return close;
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function elsewhere(run, close) {
	if (!close.repo) return false;
	const tracker = run.ctx.tracker();
	if (!tracker) return false;
	return repoSlug(close.repo) !== repoSlug(tracker);
}

/**
 * @param {Run} run
 * @param {Close} close
 * @param {string} n
 * @param {string} fields
 * @returns {string}
 */
function viewIssue(run, close, n, fields) {
	const left = callBudget(run);
	if (left < MIN_CALL_MS) throw new Error("no time left in the guard's budget");
	const out = run.ctx.gh(
		[
			"issue",
			"view",
			n,
			"--json",
			fields,
			...(close.repo ? ["--repo", close.repo] : []),
		],
		left,
	);
	if (!out) throw new Error("gh printed nothing");
	return out;
}

/**
 * @param {Run} run
 * @param {Close} close
 * @returns {Issue | null}
 */
function fetchIssue(run, close) {
	const key = `${close.repo}#${close.issue}`;
	if (run.fetched === key) return run.issue;
	run.issue = null;
	run.fetched = key;
	let out;
	try {
		out = viewIssue(
			run,
			close,
			close.issue,
			"comments,title,parent,labels,body,subIssues,url,createdAt",
		);
	} catch {
		return null;
	}
	/** @type {Record<string, unknown> | undefined} */
	let data;
	try {
		/** @type {unknown} */
		const parsed = JSON.parse(out);
		data = parsed === null ? {} : (asObject(parsed) ?? undefined);
	} catch {
		data = undefined;
	}
	run.issue = { data };
	return run.issue;
}

/** @param {unknown} v */
const field = (v) =>
	v === null || v === undefined || v === false ? "" : String(v);

/** @param {Record<string, unknown>} data */
const newestComment = (data) =>
	field(
		Array.isArray(data.comments)
			? asObject(data.comments.at(-1))?.body
			: undefined,
	);

/**
 * @param {Run} run
 * @param {Close} close
 */
function judgeCard(run, close) {
	const fault = cardFault(run, close);
	if (fault) run.ctx.log(`${fault} — card state unchecked`);
}

/**
 * @param {Run} run
 * @param {Close} close
 * @returns {string}
 */
function cardFault(run, close) {
	const data = fetchIssue(run, close)?.data;
	if (!data) return "";
	const title = field(data.title);
	const m = CARD_TITLE_RE.exec(title);
	if (!m)
		return LOOSE_CARD_TITLE_RE.test(title)
			? `title "${[...title].slice(0, TITLE_EXCERPT_CHARS).join("")}" looks like a card id this guard will not parse, so it`
			: "";
	const id = requiredGroup(m, 1, CARD_TITLE_RE);
	if (field(asObject(data.parent)?.number)) return "";
	const labels = Array.isArray(data.labels)
		? data.labels
				.map((/** @type {unknown} */ l) => field(asObject(l)?.name))
				.join(" ")
		: "";
	if (` ${labels} `.includes(" wayfinder:map ")) return "";
	const got = run.ctx.tree().read(ROADMAP);
	if (got.state === "unreadable")
		return `could not read the roadmap, so card ${id}`;
	// workflow-core#5576
	if (got.state === "absent") return "";
	const roadmap = got.data;
	const count = roadmap.split(`id:"${id}",`).length - 1;
	if (count !== 1) return `${id} names ${count} cards on the roadmap, so it`;
	// guess, workflow-core#2798
	const window =
		new RegExp(`id:"${id}",[^\\n]{0,200}`, "u").exec(roadmap)?.[0] ?? "";
	const state = /state:"([a-z]*)"/.exec(window)?.[1] ?? "";
	if (!state) return `card ${id} has no readable state, so it`;
	if (state !== "done") denyCard(run, close, id, state);
	return "";
}

/**
 * @param {Run} run
 * @param {Close} close
 * @param {string} id
 * @param {string} state
 * @returns {never}
 */
function denyCard(run, close, id, state) {
	return deny(
		run.ctx,
		close.echoed,
		`This closes the issue for roadmap card \`${id}\`, and that card is still \`${state}\`, not \`done\`: @CMD@

Close it with **/card-close ${close.issue}** instead.

${ruleOrFallback(run.ctx, "card-close-by-hand", "A roadmap card's own issue is closed by /card-close, never by hand")}`,
	);
}

/**
 * @param {Run} run
 * @param {Close} close
 * @param {boolean} notPlanned
 */
function judgeChildren(run, close, notPlanned) {
	const data = fetchIssue(run, close)?.data;
	if (!data) {
		if (notPlanned)
			run.ctx.log(
				`could not read ${close.repo}#${close.issue} — open sub-issues unchecked`,
			);
		return;
	}
	const nodes = asObject(data.subIssues)?.nodes;
	if (!Array.isArray(nodes)) {
		run.ctx.log(
			`no subIssues in ${close.repo}#${close.issue}'s payload — open sub-issues unchecked`,
		);
		return;
	}
	if (!nodes.some((k) => field(asObject(k)?.state) === "OPEN")) return;
	const { openChildrenRefusal } = require("./open-children.js");
	const refusal = openChildrenRefusal(
		close.issue,
		field(data.url).replace(/(?<![0-9])[0-9]+$/, ""),
		nodes.map((/** @type {unknown} */ k) => {
			const kid = asObject(k);
			return {
				number: field(kid?.number),
				title: field(kid?.title),
				url: field(kid?.url),
				open: field(kid?.state) === "OPEN",
			};
		}),
	);
	deny(
		run.ctx,
		close.echoed,
		`This close leaves a sub-issue open: @CMD@

${refusal}`,
	);
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function judgeCriteria(run, close) {
	const issue = fetchIssue(run, close);
	if (!issue) return false;
	const body = field(issue.data?.body);
	if (!CRITERIA_HEADING_RE.test(body.toLowerCase())) return true;
	const { unmetCriteria } = require("./ticket-criteria.js");
	const unmet = trimEndRun(
		unmetCriteria(body)
			.map((i) => i.text)
			.join("\n"),
		"\n",
	);
	if (!unmet) return true;
	return deny(
		run.ctx,
		close.echoed,
		`This closes #${close.issue} over acceptance criteria neither ticked nor waived: @CMD@

${unmet
	.split("\n")
	.map((l) => `  - [ ] ${l}`)
	.join("\n")}

Re-run the close once each is ticked or waived — or, abandoning the issue, with --reason "not planned".

${ruleOrFallback(run.ctx, "ticket-criteria-unticked", "Tick each acceptance criterion this session verified, or annotate it **waived:** <why>, before closing")}`,
	);
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function judgeWaivedFollowups(run, close) {
	const at = `${close.repo}#${close.issue}`;
	const { waivedCheckRefusal } = require("./waived-followups.mts");
	const { refusal, unchecked } = waivedCheckRefusal(
		Number(close.issue),
		field(fetchIssue(run, close)?.data?.body),
		(n) => {
			const data = asObject(
				JSON.parse(viewIssue(run, close, String(n), "state,body")),
			);
			return { state: field(data?.state), body: field(data?.body) };
		},
	);
	for (const note of unchecked)
		run.ctx.log(`Waived check line on ${at} unchecked: ${note}`);
	if (refusal)
		deny(
			run.ctx,
			close.echoed,
			`This close waives an acceptance check to a follow-up that does not say so: @CMD@

${refusal}`,
		);
}

/**
 * @param {Run} run
 * @param {Close} close
 * @param {string} subject
 */
function skipsHiddenComment(run, close, subject) {
	if (close.commentHidden)
		run.ctx.log(
			`could not read the --comment of a gh issue close on ${close.repo}#${close.issue} — ${subject} unchecked`,
		);
	return close.commentHidden;
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function judgeTicketedTags(run, close) {
	const { ticketedRefusal } = require("./ticketed-tags.js");
	const refusal = ticketedRefusal(close.comment);
	if (refusal)
		deny(
			run.ctx,
			close.echoed,
			`This close posts a whole-spec review that tickets a finding naming no exception: @CMD@

${refusal}`,
		);
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function judgeCitedLimits(run, close) {
	const { citedLimitDenial } = require("./cited-limits.mts");
	const cited = citedLimitDenial(close.comment, {
		tree: () => run.ctx.tree(),
		parse: (register, keys) =>
			require("./rulings.mts").parseRegister(register, keys),
		log: (what) => run.ctx.log(what),
	});
	if (cited) deny(run.ctx, close.echoed, cited);
}

/**
 * @param {Run} run
 * @param {Close} close
 */
function judgeOutstanding(run, close) {
	const at = `${close.repo}#${close.issue}`;
	if (skipsHiddenComment(run, close, "Outstanding line")) return;
	const {
		buildRefusalText,
		hasOutstandingLine,
		judge: judgeLine,
	} = require("./outstanding-line.js");
	let said;
	let from;
	if (hasOutstandingLine(close.comment)) {
		said = close.comment;
		from = "this close's own --comment";
	} else {
		const data = fetchIssue(run, close)?.data;
		if (!data)
			return open(
				run.ctx,
				`could not read comments on ${at} — close allowed unchecked`,
			);
		said = newestComment(data);
		from = `#${close.issue}'s newest comment — an older one does not count`;
	}
	const left = callBudget(run);
	if (left < MIN_CALL_MS)
		open(
			run.ctx,
			`no time left in the guard's budget to judge ${at}'s Outstanding line — close allowed unchecked`,
		);
	const verdict = judgeLine(said, {
		grammar: "outstanding",
		self: close.issue,
		tracker: close.repo ? repoSlug(close.repo) : (run.ctx.tracker() ?? null),
		timeoutMs: left,
		log: null,
		gh: (args, { timeout }) => run.ctx.gh(args, timeout),
	});
	if (verdict.ok) {
		for (const line of verdict.unchecked)
			if (line) run.ctx.log(`Outstanding open-check on ${at}: ${line}`);
		return;
	}
	deny(
		run.ctx,
		close.echoed,
		`This close does not say what is still outstanding in the form this guard reads: @CMD@

Read: ${from}.
${trimEndRun(buildRefusalText(verdict), "\n")}

${ruleOrFallback(run.ctx, "close-outstanding", "Every close says what is still outstanding, on a line beginning **Outstanding:**")}

In one call, with the comment checked before anything is written: node ${run.ctx.scriptPath("resolve-ticket.js")} <n> --comment-file <file>. It refuses a comment without a passing **Outstanding:** line, a **Bound:** line, a **Values:** line (**Values:** none where nothing is house or untraced) or a **Practice:** line, and one naming a commit sha without a **Door:** line.`,
	);
}

/**
 * @typedef {object} RefusalRule
 * @property {string} reader
 * @property {string} subject
 * @property {(at: string) => string} reading
 * @property {{ line: string, hasLine: (text: string) => boolean }} [escape]
 * @property {(ctx: CloseContext, n: number, timeoutMs: number,
 *  read: { comment: string, issue: Record<string, unknown> | undefined }) => RefusalRead} read
 * @property {number} capMs
 * @property {boolean} readsIssue
 * @property {string} opening
 * @property {string} remedy
 */

/** @type {RefusalRule} */
const CENSUS_RULE = {
	reader: "the census reader",
	subject: "census rows",
	reading: (at) => `${at}'s census rows`,
	read: (ctx, n, ms, { issue }) =>
		ctx.census(n, field(issue?.createdAt), ms, ctx.tree().root),
	capMs: CENSUS_CALL_MS,
	readsIssue: true,
	opening: "The census check refuses this close",
	remedy: "each is brought current",
};

/** @type {RefusalRule} */
const LANDING_RULE = {
	reader: "the landing reader",
	subject: "landing",
	reading: (at) => `whether ${at}'s commits landed`,
	escape: {
		line: "an Unlanded line",
		hasLine: (text) => require("./unlanded-commits.js").hasUnlandedLine(text),
	},
	read: (ctx, n, ms, { comment }) =>
		ctx.landing(n, comment, ms, ctx.tree().root),
	capMs: CALL_MS,
	readsIssue: false,
	opening: "This close reports work that has not landed",
	remedy: "they are pushed",
};

/**
 * @param {Run} run
 * @param {Close} close
 */
const judgeCensus = (run, close) => judgeRefusalRule(run, close, CENSUS_RULE);

/**
 * @param {Run} run
 * @param {Close} close
 */
const judgeLanding = (run, close) => judgeRefusalRule(run, close, LANDING_RULE);

/**
 * @param {Run} run
 * @param {Refusal} read
 */
function holdPassStep(run, { onPass }) {
	if (onPass) run.passSteps.push(onPass);
}

/**
 * @param {Run} run
 * @param {Close} close
 * @param {RefusalRule} rule
 */
function judgeRefusalRule(run, close, rule) {
	const at = `${close.repo}#${close.issue}`;
	if (elsewhere(run, close)) return;
	if (rule.escape && skipsHiddenComment(run, close, rule.subject)) return;
	const issue = fetchIssue(run, close);
	const newest = issue?.data ? newestComment(issue.data) : "";
	const left = callBudget(run, rule.capMs);
	if (left < MIN_CALL_MS) {
		run.ctx.log(
			`no time left in the guard's budget to read ${rule.reading(at)} — unchecked`,
		);
		return;
	}
	/** @param {string} why */
	const noVerdict = (why) =>
		run.ctx.log(
			`${rule.reader} gave no verdict on ${at} — ${rule.subject} unchecked`,
			why,
		);
	const n = Number(close.issue);
	if (n < 1) return noVerdict(`${close.issue} is no issue number`);
	const said = `${close.comment}\n\n${newest}`;
	if (rule.escape?.hasLine(said)) return;
	const unread = () =>
		run.ctx.log(
			`could not read ${at}'s ${rule.escape ? `newest comment for ${rule.escape.line}` : "issue"} — ${rule.subject} unchecked`,
		);
	if (!issue && rule.readsIssue) return unread();
	/** @type {RefusalRead} */
	let read;
	try {
		read = rule.read(run.ctx, n, left, {
			comment: close.comment || newest,
			issue: issue?.data,
		});
	} catch (e) {
		return noVerdict(caught(e).message);
	}
	if ("outOfBudget" in read) {
		run.ctx.log(
			`${rule.reader} ran out of the guard's time budget on ${at} — ${rule.subject} unchecked`,
		);
		return;
	}
	if (!read.refusal) return holdPassStep(run, read);
	if (!issue) return unread();
	deny(
		run.ctx,
		close.echoed,
		`${rule.opening}: @CMD@

@VERBATIM@ Where it goes: ${ruleOrFallback(run.ctx, "close-outstanding-where", "the close's own --comment, else the newest comment")}

Re-run the close once ${rule.remedy}${rule.escape ? " or the line is written" : ""} — or, abandoning the issue, with --reason "not planned".`,
		read.refusal,
	);
}

module.exports = { field: "command", noun: "command", decide };
