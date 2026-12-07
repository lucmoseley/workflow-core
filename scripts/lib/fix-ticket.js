const { citedIssues } = require("./cited-issues.js");
const { requiredGroup } = require("./regex-group.mts");
const {
	buildCauseLine,
	buildDropAcceptance,
	buildDropEvidence,
} = require("./drop-evidence.js");
const { parseFiledLine } = require("./filed-line.js");
const { buildScriptFilerArgv } = require("./script-filer-argv.js");
const { FilingRefusedError } = require("./filing-refused.js");
const { gh, ghIssueListAll, parseErrLine } = require("./gh.js");
const { objectsOrThrow } = require("./json-shape.mts");
const { spawnGitSync } = require("./git.js");
const { parseMessageLine } = require("./first-line.js");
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
const { requireKey } = require("./workflow-core-config.js");

/**
 * @typedef {import("./lander-records.js").Drop} Drop
 * @typedef {import("./queue-lander.js").DroppedRef} DroppedRef
 */

// guess, #5529
const SUBJECT_MAX = 72;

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
		citer: `a commit on ${queued}`,
		uncited: `No commit on ${queued} cites a ticket of this repo.`,
		reopenNote: `Reopened by the queue lander: ${queued} at ${sha}, which cites it, was dropped and its owning session was not read as working. Its fix ticket follows as a sub-issue.`,
		noun: "fix ticket",
		body: `## What to build

The queue lander (#4458) dropped \`${queued}\` at ${sha}: ${buildDropEvidence(d)}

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
 *   comment: (n: number, text: string) => void,
 *   hasComment: (n: number, text: string) => boolean,
 *   close: (n: number, comment: string) => void}} DropFilerDeps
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
 *   | "closeDropTicket" | "reopenDropTicket">}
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
			if (deps.stateOf(ticket) === "closed")
				deps.reopen(ticket, buildDropReopenComment(d, left));
		},
	};
}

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
	if ("filed" in placed) return placed.filed;
	const ran = file({ standalone: placed.why });
	if (ran.status === 0) return parseFiledLine(ran.stdout);
	const why = `${t.noun} for ${t.citer} not filed: ${parseMessageLine(ran.stderr)}`;
	throw ran.status === 2 ? new FilingRefusedError(why) : new Error(why);
}

/**
 * @param {Ticket} t
 * @param {(placement: Placement) => Ran} file
 * @param {Pick<FilerDeps, "stateOf" | "reopen">} deps
 * @returns {{filed: {line: string, n: number}} | {why: string}}
 */
function fileUnderCited(t, file, deps) {
	if (t.cited === null) return { why: t.uncited };
	const unready = underCited(t.cited, t, deps);
	if (unready !== null) return { why: unready };
	const { n, citer } = t.cited;
	const ran = file({ parent: n });
	if (ran.status === 0) return { filed: parseFiledLine(ran.stdout) };
	return {
		why: `file-issue refused it under #${n}, which ${citer} cites: ${parseMessageLine(ran.stderr)}`,
	};
}

/**
 * @param {Cite} cited
 * @param {Pick<Ticket, "reopenNote">} t
 * @param {Pick<FilerDeps, "stateOf" | "reopen">} deps
 * @returns {string|null}
 */
function underCited({ n, citer }, t, { stateOf, reopen }) {
	try {
		if (stateOf(n) === "closed") reopen(n, t.reopenNote);
		return null;
	} catch (err) {
		return `#${n}, which ${citer} cites, could not be read or reopened: ${parseErrLine(err)}`;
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
	};
}

module.exports = {
	dropTicketFiler,
	liveFilerDeps,
};
