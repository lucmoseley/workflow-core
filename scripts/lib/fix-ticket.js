const { citedIssues } = require("./cited-issues.js");
const { requiredGroup } = require("./regex-group.mts");
const {
	buildCauseLine,
	buildDropAcceptance,
	buildDropEvidence,
} = require("./drop-evidence.js");
const { parseFiledLine } = require("./filed-line.js");
const { buildScriptFilerArgv } = require("./script-filer-argv.js");
const { clipToSentence } = require("./clip-sentence.mts");
const { FilingRefusedError } = require("./filing-refused.js");
const { gh, ghApiSlurp, ghIssueListAll, parseErrLine } = require("./gh.js");
const { objectsOrThrow } = require("./json-shape.mts");
const { spawnGitSync } = require("./git.js");
const { parseFirstLine, parseMessageLine } = require("./first-line.js");
const {
	LANDER_GIT_TIMEOUT_MS,
	RELANDS_TRAILER,
	short,
} = require("./lander-git.js");
const { queueBranch, VERIFIED_BRANCH } = require("./landing-refs.js");
const { ownerTicketOf } = require("./owner-ticket.mts");
const { liveQueueDeps } = require("./queue-issue.js");
const { takesLabel } = require("./takes-label.js");
const { tickBeforeClose } = require("./ticket-criteria.js");
const { fileDistinctFromSimilar } = require("./similar-titles.js");
const { readOwnFilings } = require("./own-acts.js");
const { readSubIssues } = require("./issue-tree.js");
const { runLinkSync } = require("./link-writer.js");
const { requireKey } = require("./workflow-core-config.js");

/**
 * @typedef {import("./lander-records.js").Drop} Drop
 * @typedef {import("./queue-lander.js").DroppedRef} DroppedRef
 */

// guess, workflow-core#5529
const SUBJECT_MAX = 72;
// guess, workflow-core#7930
const REFUSAL_LINE_MAX = 2000;
// guess, workflow-core#7930
const REFUSAL_TEXT_MAX = 8000;

const TRAILING_CITE = /\(#(\d+)\)$/;

/** @param {string} subject */
const cutSubject = (subject) =>
	subject.length > SUBJECT_MAX
		? `${subject.slice(0, SUBJECT_MAX - 1)}…`
		: subject;

const quoteSubject = (/** @type {string} */ subject) =>
	`\`${subject.replaceAll("`", "'")}\``;

/**
 * @typedef {{status: number|null, stdout: string, stderr: string}} Ran
 * @typedef {import("./script-filer-argv.js").Placement} Placement
 * @typedef {object} FilerDeps
 * @property {(args: string[], input: string) => Ran} fileIssue
 * @property {(n: number) => "open" | "closed"} stateOf
 * @property {(n: number, comment: string) => void} reopen
 * @property {(n: number, text: string) => void} comment
 * @property {(n: number, text: string) => boolean} hasComment
 * @property {(blocked: number, blocker: number) => string|null} linkBlocker
 */

/**
 * @typedef {{n: number, citer: string}} Cite
 */

/**
 * @param {string} name
 * @param {readonly string[]} subjects
 * @param {string} citer
 * @returns {Cite|null}
 */
function owningTicket(name, subjects, citer) {
	const owner = ownerTicketOf(name);
	if (owner !== null)
		return { n: owner, citer: `the name ${queueBranch(name)}` };
	for (const s of subjects) {
		const trailing = TRAILING_CITE.exec(s.trimEnd());
		if (trailing)
			return { n: Number(requiredGroup(trailing, 1, TRAILING_CITE)), citer };
	}
	for (const s of subjects) {
		const [first] = citedIssues(s);
		if (first !== undefined) return { n: first, citer };
	}
	return null;
}

/**
 * @param {string} name
 */
const dropTicketPrefix = (name) => `Fix ${queueBranch(name)},`;

/**
 * @param {Drop} d
 * @param {readonly DroppedRef[]} held
 * @param {string} subject
 * @returns {Omit<Ticket, "cited" | "checked">}
 */
function dropTicketIssue(d, held, subject) {
	const { name, sha } = d;
	const queued = queueBranch(name);
	const kept = held
		.map(
			(h) => `- \`${h.ref}\` at ${h.sha}${h.sha === sha ? ", this drop" : ""}`,
		)
		.join("\n");
	return {
		title: `${dropTicketPrefix(name)} dropped by the queue lander: ${cutSubject(subject)}`,
		citer: commitCiter(queued),
		uncited: `No commit on ${queued} cites a ticket of this repo.`,
		reopenNote: `${reopenPrefix(queued)}${sha}, which cites it, was dropped and its owning session was not read as working.`,
		reopenWhy: ` Why it was dropped: ${buildDropEvidence(d)}`,
		unfiledNote: `The queue lander could not file the fix ticket for ${queued} at ${sha}, which cites this ticket`,
		noun: "fix ticket",
		body: `## What to build

The queue lander (workflow-core#4458) dropped \`${queued}\` at ${sha}: ${buildDropEvidence(d)}

Its owning session was not read as working on it. The lander keeps each drop of this branch at a dropped ref:

${kept}

It closes this ticket once \`main\`, a live queue ref for the same ticket or a later drop of it holds the work, deletes them once \`main\` holds it, and replaces this body where the branch is dropped again. Re-landing the work changed, or from another branch? Open a line of that commit's message, or of any later one, with \`${RELANDS_TRAILER}: ${sha}\`: once \`main\` or such a ref holds it, the lander reads the drop as carried. A re-land of a re-land counts: a \`${RELANDS_TRAILER}:\` line naming a later drop's tip carries every drop that tip names in turn.

Tip commit: ${quoteSubject(subject)}

## Acceptance criteria

- [ ] ${buildDropAcceptance(d)}
`,
	};
}

/**
 * @typedef {{number: number, title: string, body: string}} OpenTicket
 * @typedef {FilerDeps & {subjectsOf: (base: string,
 *   tip: string) => string[], openUnits: (parent: number|null) => number[],
 *   bodyOf: (n: number) => string,
 *   openTitled: (prefix: string) => OpenTicket[],
 *   refresh: (n: number, body: string) => void,
 *   close: (n: number, comment: string) => void,
 *   readOpenBlocked: (n: number) => number[],
 *   readOpenBlockers: (n: number) => number[]}} DropFilerDeps
 */

/**
 * @param {DropFilerDeps} deps
 * @param {Drop} d
 * @returns {[string, ...string[]]}
 */
function readDropSubjects(deps, d) {
	const [tip, ...rest] = deps.subjectsOf(d.onto, d.sha);
	if (tip === undefined)
		throw new Error(
			`${queueBranch(d.name)} at ${short(d.sha)} has no commit off ${short(d.onto)}`,
		);
	return [tip, ...rest];
}

/**
 * @param {DropFilerDeps} deps
 * @param {string} name
 * @returns {OpenTicket|null}
 */
function readOpenDropTicket(deps, name) {
	const [first] = deps
		.openTitled(dropTicketPrefix(name))
		.sort((a, b) => a.number - b.number);
	return first ?? null;
}

/**
 * @param {Drop} d
 * @param {import("./queue-lander.js").Carriage} by
 * @returns {string}
 */
function buildDropCloseComment(d, by) {
	const held = `Closed by the queue lander: \`${by.ref}\` at ${by.sha} holds the work of \`${queueBranch(d.name)}\` dropped at ${d.sha}: ${by.how}.`;
	return by.ref === VERIFIED_BRANCH
		? held
		: `${held} That ref is not on \`main\` yet, so \`${d.ref}\` stays until \`main\` holds the work.`;
}

/**
 * @param {Drop} d
 * @param {import("./queue-lander.js").Carriage} left
 * @returns {string}
 */
function buildDropReopenComment(d, left) {
	return `Reopened by the queue lander: \`${left.ref}\` at ${left.sha}, which held the work of \`${queueBranch(d.name)}\` dropped at ${d.sha}, left without reaching \`main\`. \`${d.ref}\` still holds that work.`;
}

/**
 * @param {DropFilerDeps} deps
 * @returns {Pick<import("./queue-lander.js").QueueTracker,
 *   "fileDropTicket" | "findDropTicket" | "refreshDropTicket"
 *   | "closeDropTicket" | "reopenDropTicket" | "closeCitedTickets">}
 */
function dropTicketFiler(deps) {
	return {
		findDropTicket: (name) => readOpenDropTicket(deps, name)?.number ?? null,
		fileDropTicket(d, held) {
			const subjects = readDropSubjects(deps, d);
			const [subject] = subjects;
			const issue = dropTicketIssue(d, held, subject);
			const open = readOpenDropTicket(deps, d.name);
			if (open !== null) return updateTicket(deps, open, d, issue.body);
			const { n, line } = fileTicket(deps, {
				...issue,
				cited: owningTicket(d.name, subjects, issue.citer),
				checked: deps.openUnits,
			});
			return { number: n, line };
		},
		refreshDropTicket(ticket, d, held) {
			const [subject] = readDropSubjects(deps, d);
			deps.refresh(ticket, dropTicketIssue(d, held, subject).body);
		},
		closeDropTicket(ticket, d, by) {
			if (deps.stateOf(ticket) === "closed") return;
			tickBeforeClose(
				ticket,
				deps.bodyOf(ticket),
				buildDropAcceptance(d),
				deps.refresh,
			);
			deps.close(ticket, buildDropCloseComment(d, by));
		},
		reopenDropTicket(ticket, d, left) {
			deps.reopen(ticket, buildDropReopenComment(d, left));
		},
		closeCitedTickets(ticket, d, landed, ports) {
			if (ticket === null) {
				closeReopenedCited(deps, d, landed, ports);
				return;
			}
			for (const n of deps.readOpenBlocked(ticket)) {
				if (!deps.hasComment(n, CITED_REOPEN)) continue;
				const held = readCloseHold(deps, n, ticket, ports.isClaimed);
				if (held !== null) {
					ports.say(`#${n} not closed again: ${held}`);
					continue;
				}
				const work =
					landed === null
						? ""
						: `, and its work is on \`main\` at ${landed.sha}`;
				deps.close(
					n,
					`Closed again by the queue lander: its fix ticket #${ticket}, for \`${queueBranch(d.name)}\` dropped at ${d.sha}, is closed${work}.`,
				);
				ports.say(`closed #${n} again, as its fix ticket #${ticket} is closed`);
			}
		},
	};
}

/**
 * @param {Pick<DropFilerDeps, "readOpenBlockers">} deps
 * @param {number} n
 * @param {number|null} ticket
 * @param {(n: number) => boolean} isClaimed
 * @returns {string|null}
 */
function readCloseHold(deps, n, ticket, isClaimed) {
	if (isClaimed(n)) return "a live session claims it";
	const others = deps.readOpenBlockers(n).filter((b) => b !== ticket);
	return others.length > 0
		? `${others.map((b) => `#${b}`).join(", ")} still blocks it`
		: null;
}

/**
 * @param {DropFilerDeps} deps
 * @param {Drop} d
 * @param {import("./queue-lander.js").Carriage|null} landed
 * @param {{isClaimed: (n: number) => boolean, say: (line: string) => void}} ports
 */
function closeReopenedCited(deps, d, landed, { isClaimed, say }) {
	if (landed === null) return;
	const queued = queueBranch(d.name);
	const cited = owningTicket(
		d.name,
		deps.subjectsOf(d.onto, d.sha),
		commitCiter(queued),
	);
	if (cited === null) return;
	const { n } = cited;
	if (deps.stateOf(n) === "closed") return;
	if (!deps.hasComment(n, reopenPrefix(queued))) return;
	const held = readCloseHold(deps, n, null, isClaimed);
	if (held !== null) {
		say(`#${n} not closed again: ${held}`);
		return;
	}
	deps.close(
		n,
		`Closed again by the queue lander: \`${queued}\`, dropped at ${d.sha}, which reopened it, has its work on \`main\` at ${landed.sha}, and no fix ticket was filed for it.`,
	);
	say(
		`closed #${n} again, as the work of \`${queued}\` dropped at ${short(d.sha)} is on \`main\``,
	);
}

const CITED_REOPEN = "Reopened by the queue lander: ";

/** @param {string} queued */
const reopenPrefix = (queued) => `${CITED_REOPEN}${queued} at `;

/** @param {string} queued */
const commitCiter = (queued) => `a commit on ${queued}`;

/**
 * @param {DropFilerDeps} deps
 * @param {OpenTicket} open
 * @param {Drop} d
 * @param {string} body
 * @returns {{number: number, line: string}}
 */
function updateTicket(deps, open, d, body) {
	const { number } = open;
	if (open.body.includes(d.sha))
		return { number, line: `fix ticket already open: #${number}` };
	if (!deps.hasComment(number, d.sha))
		deps.comment(
			number,
			`The queue lander dropped \`${queueBranch(d.name)}\` again, at ${d.sha}: ${buildCauseLine(d.cause)}. This ticket's body now describes that drop.`,
		);
	deps.refresh(number, body);
	return {
		number,
		line: `fix ticket updated: #${number} now names ${queueBranch(d.name)} at ${short(d.sha)}`,
	};
}

/**
 * @typedef {object} Ticket
 * @property {string} title
 * @property {string} body
 * @property {Cite|null} cited
 * @property {string} citer
 * @property {string} uncited
 * @property {string} reopenNote
 * @property {string} reopenWhy
 * @property {string} unfiledNote
 * @property {string} noun
 * @property {(parent: number|null) => readonly number[]} checked
 */

/**
 * @param {FilerDeps} deps
 * @param {Ticket} t
 * @returns {{line: string, n: number}}
 */
function fileTicket(deps, t) {
	/** @param {Placement} placement */
	const file = (placement) => {
		const args = buildScriptFilerArgv({
			title: t.title,
			labels: [takesLabel("implement"), "kind:ticket"],
			placement,
			origin: "lander-script",
			sizeLineChecked: t.checked(
				"parent" in placement ? placement.parent : null,
			),
		});
		return fileDistinctFromSimilar(args, (a) => deps.fileIssue(a, t.body));
	};
	const placed = fileUnderCited(t, file, deps);
	if ("filed" in placed) {
		const { filed } = placed;
		return placed.reopened
			? tellCited(
					deps,
					t.cited,
					filed,
					`Its ${t.noun} #${filed.n} is its sub-issue.`,
				)
			: filed;
	}
	const ran = file({ standalone: placed.why });
	if (ran.status === 0) {
		const filed = parseFiledLine(ran.stdout);
		return placed.refusal === null
			? filed
			: linkCitedBlocker(deps, t, placed.refusal, filed);
	}
	const notFiled = `${t.noun} for ${t.citer} not filed: `;
	const untold =
		placed.refusal === null
			? ""
			: tellUnfiled(
					deps,
					t,
					`${placed.refusal}. Standalone it refused it too`,
					ran,
				);
	if (ran.status === 2)
		throw new FilingRefusedError(`${notFiled}${readRefusalText(ran)}${untold}`);
	throw new Error(`${notFiled}${readRefusalLine(ran)}${untold}`);
}

const FILER_PREFIX = "file-issue: ";

/**
 * workflow-core#7930
 * @param {Ran} ran
 */
function readRefusalLine({ stderr }) {
	const lines = stderr.split("\n");
	const at = lines.findLastIndex((l) => l.startsWith(FILER_PREFIX));
	if (at === -1)
		return clipToSentence(parseMessageLine(stderr), REFUSAL_LINE_MAX);
	const after = lines.slice(at + 1).join("\n");
	const thrown = parseMessageLine(after);
	const line =
		thrown === parseFirstLine(after) ? (lines[at] ?? "").trim() : thrown;
	return clipToSentence(line, REFUSAL_LINE_MAX);
}

/**
 * workflow-core#7930
 * @param {Ran} ran
 */
function readRefusalText({ stderr }) {
	const lines = stderr.trim().split("\n");
	const at = lines.findLastIndex((l) => l.startsWith(FILER_PREFIX));
	const kept = at === -1 ? lines : lines.slice(at);
	const verdict = clipToSentence(kept.at(-1) ?? "", REFUSAL_LINE_MAX);
	const text = kept.join("\n");
	return text.length <= REFUSAL_TEXT_MAX
		? text
		: `${clipToSentence(kept.slice(0, -1).join("\n"), REFUSAL_TEXT_MAX - verdict.length - 1)}\n${verdict}`;
}

/**
 * workflow-core#7930
 * @param {Pick<FilerDeps, "comment" | "hasComment">} deps
 * @param {Ticket} t
 * @param {string} under
 * @param {Ran} ran
 * @returns {string}
 */
function tellUnfiled(deps, t, under, ran) {
	if (t.cited === null) return "";
	const { n } = t.cited;
	try {
		if (deps.hasComment(n, t.unfiledNote)) return "";
		const refusal = readRefusalText(ran).replaceAll("```", "'''");
		deps.comment(
			n,
			`${t.unfiledNote}, so it stays reopened with none.${t.reopenWhy}\n\n${under}:\n\n\`\`\`text\n${refusal}\n\`\`\`\n`,
		);
		return "";
	} catch (err) {
		return `; #${n} not told of it: ${parseErrLine(err)}`;
	}
}

/**
 * workflow-core#5915, workflow-core#7353
 * @typedef {{line: string, n: number}} Filed
 * @param {Pick<FilerDeps, "linkBlocker" | "comment">} deps
 * @param {Ticket} t
 * @param {string} refusal
 * @param {Filed} filed
 * @returns {Filed}
 */
function linkCitedBlocker(deps, t, refusal, filed) {
	const cited = t.cited?.n;
	if (cited === undefined) return filed;
	const fix = filed.n;
	const unlinked = deps.linkBlocker(cited, fix);
	if (unlinked !== null)
		return tellCited(
			deps,
			t.cited,
			{
				...filed,
				line: `${filed.line}; #${cited} not blocked on it: ${unlinked}`,
			},
			`Its ${t.noun} #${fix} is filed standalone with no blocking edge to #${cited}, so nothing closes #${cited} again: ${unlinked}`,
		);
	return tellCited(
		deps,
		t.cited,
		filed,
		`Its ${t.noun} #${fix} blocks it, filed standalone as ${refusal}. The lander closes #${cited} again once #${fix} is closed and its dropped ref is reaped.`,
	);
}

/**
 * @param {Pick<FilerDeps, "comment">} deps
 * @param {Cite|null} cited
 * @param {Filed} filed
 * @param {string} text
 * @returns {Filed}
 */
function tellCited(deps, cited, filed, text) {
	if (cited === null) return filed;
	try {
		deps.comment(cited.n, text);
		return filed;
	} catch (err) {
		return {
			...filed,
			line: `${filed.line}; #${cited.n} not told of it: ${parseErrLine(err)}`,
		};
	}
}

/**
 * @typedef {{state: "reopened" | "open"} | {state: "aside", why: string}} CitedState
 * @param {Ticket} t
 * @param {(placement: Placement) => Ran} file
 * @param {Pick<FilerDeps, "stateOf" | "reopen" | "hasComment">} deps
 * @returns {{filed: Filed, reopened: boolean}
 *   | {why: string, refusal: string|null}}
 */
function fileUnderCited(t, file, deps) {
	if (t.cited === null) return { why: t.uncited, refusal: null };
	const { n, citer } = t.cited;
	const ready = underCited(t.cited, t, deps);
	if (ready.state === "aside") return { why: ready.why, refusal: null };
	const reopened = ready.state === "reopened";
	const ran = file({ parent: n });
	if (ran.status === 0) return { filed: parseFiledLine(ran.stdout), reopened };
	const refusal = `file-issue refused it under #${n}, which ${citer} cites: ${readRefusalLine(ran)}`;
	return { why: refusal, refusal: reopened ? refusal : null };
}

/**
 * @param {Cite} cited
 * @param {Pick<Ticket, "reopenNote" | "reopenWhy" | "unfiledNote">} t
 * @param {Pick<FilerDeps, "stateOf" | "reopen" | "hasComment">} deps
 * @returns {CitedState}
 */
function underCited({ n, citer }, t, { stateOf, reopen, hasComment }) {
	try {
		if (stateOf(n) === "closed") {
			if (hasComment(n, t.unfiledNote))
				return {
					state: "aside",
					why: `#${n}, which ${citer} cites, is closed, and an earlier run reopened it for this drop and could not file its fix ticket: not reopened again`,
				};
			reopen(n, `${t.reopenNote}${t.reopenWhy}`);
			return { state: "reopened" };
		}
		return { state: hasComment(n, t.reopenNote) ? "reopened" : "open" };
	} catch (err) {
		return {
			state: "aside",
			why: `#${n}, which ${citer} cites, could not be read or reopened: ${parseErrLine(err)}`,
		};
	}
}

/**
 * @param {string} root
 * @param {string[]} args
 * @returns {string}
 */
function readGitIn(root, args) {
	const r = spawnGitSync(args, {
		cwd: root,
		encoding: "utf8",
		timeout: LANDER_GIT_TIMEOUT_MS,
	});
	if (r.status !== 0)
		throw new Error(
			`git ${args[0]} could not read ${args.at(-1)}: ${r.stderr.trim() || r.error?.message}`,
		);
	return r.stdout;
}

/**
 * @param {string} repo
 * @param {number} n
 * @param {"blocking" | "blocked_by"} side
 * @returns {number[]}
 */
const readOpenDependencies = (repo, n, side) =>
	objectsOrThrow(
		ghApiSlurp([`repos/${repo}/issues/${n}/dependencies/${side}`]),
		`#${n}'s ${side} dependencies`,
		{ number: "number", state: "string" },
	).flatMap(({ number, state }) => (state === "open" ? [number] : []));

/**
 * @param {string} root
 * @returns {DropFilerDeps}
 */
function liveFilerDeps(root) {
	const repo = () => requireKey("tracker", { root });
	const queue = liveQueueDeps(root);
	return {
		subjectsOf: (base, tip) =>
			readGitIn(root, ["log", "--format=%s", `${base}..${tip}`])
				.split("\n")
				.filter(Boolean),
		openTitled: (prefix) =>
			objectsOrThrow(
				ghIssueListAll("drop fix tickets", [
					"--repo",
					repo(),
					"--state",
					"open",
					"--json",
					"number,title,body",
				]),
				`${repo()}'s open issues`,
				{ number: "number", title: "string" },
			).flatMap(({ number, title, body }) =>
				title.startsWith(prefix)
					? [{ number, title, body: typeof body === "string" ? body : "" }]
					: [],
			),
		refresh: queue.refresh,
		comment: (n, text) => {
			gh(["issue", "comment", String(n), "--repo", repo(), "--body", text]);
		},
		hasComment: (n, text) =>
			gh([
				"issue",
				"view",
				String(n),
				"--repo",
				repo(),
				"--json",
				"comments",
				"--jq",
				".comments[].body",
			]).includes(text),
		bodyOf: (n) =>
			gh([
				"issue",
				"view",
				String(n),
				"--repo",
				repo(),
				"--json",
				"body",
				"--jq",
				".body",
			]),
		close: queue.close,
		fileIssue: queue.fileIssue,
		openUnits: (parent) => [
			...(parent === null
				? []
				: objectsOrThrow(
						readSubIssues(parent, repo()),
						`#${parent}'s sub-issues`,
						{ number: "number" },
					).map((k) => k.number)),
			...readOwnFilings(repo()).numbers,
		],
		stateOf: (n) =>
			gh([
				"issue",
				"view",
				String(n),
				"--repo",
				repo(),
				"--json",
				"state",
				"--jq",
				".state",
			]).trim() === "CLOSED"
				? "closed"
				: "open",
		reopen: (n, comment) => {
			gh([
				"issue",
				"reopen",
				String(n),
				"--repo",
				repo(),
				"--comment",
				comment,
			]);
		},
		linkBlocker: (blocked, blocker) => {
			const o = runLinkSync("blocker", [String(blocked), String(blocker)], {
				repo: repo(),
			});
			return o.code === 0 ? null : o.err.trim() || o.reason || `exit ${o.code}`;
		},
		readOpenBlocked: (n) => readOpenDependencies(repo(), n, "blocking"),
		readOpenBlockers: (n) => readOpenDependencies(repo(), n, "blocked_by"),
	};
}

module.exports = {
	dropTicketFiler,
	liveFilerDeps,
};
