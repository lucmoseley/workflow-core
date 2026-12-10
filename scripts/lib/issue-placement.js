const { asObject } = require("./json-shape.mts");
const { tableRowCells } = require("./markdown-table.mts");
const { ghRuns, parseCommand, walkCommands } = require("./shell-parse.js");

/**
 * @typedef {{ title: string, labels: string[] }} IssueView
 * @typedef {{
 *   viewIssue: (n: string, fields: string, timeoutMs: number) => IssueView | null,
 *   sessionName: (session: string) => string,
 *   claimFirstInPrompt: (promptId: string) => boolean,
 * }} PlacementPorts
 * @typedef {{ orphanWhy: string, takesChoices: string }} PlacementRules
 * @typedef {import("./kit-context.js").KitContext & PlacementPorts & { session: string }} PlacementContext
 */

// #5528 guess: a 3s session-issue lookup plus MAX_ASK 2s lookups inside the dispatch's PostToolUse budget
const SESSION_VIEW_MS = 3000;
const ISSUE_VIEW_MS = 2000;
const MAX_ASK = 2;

const TAKES_FIELD = "the field that says which command opens it";

// lucmoseley/mantahostels#437, lucmoseley/mantahostels#442
const BACKGROUNDED = /Command running in background|Output is being written to/;
const CARD_TITLE = /^[a-z0-9][a-z0-9-]* — /;

/** @param {unknown} response */
function outputOf(response) {
	if (typeof response === "string") return response;
	const r = asObject(response);
	if (!r) return "";
	return typeof r.stdout === "string" || typeof r.stderr === "string"
		? `${r.stdout ?? ""}\n${r.stderr ?? ""}`
		: JSON.stringify(r);
}

/** @param {unknown} response */
const backgrounded = (response) =>
	!!asObject(response)?.backgroundTaskId ||
	BACKGROUNDED.test(outputOf(response));

/** @param {string} line */
function issueOfUrlLine(line) {
	const url = line.trim();
	if (!/^https?:\/\//.test(url) || /\s/.test(url)) return "";
	const n = url.slice(url.lastIndexOf("/issues/") + "/issues/".length);
	return url.includes("/issues/") && /^\d+$/.test(n) ? n : "";
}

/** @param {string} out */
const createdIn = (out) => [
	...new Set(out.split("\n").map(issueOfUrlLine).filter(Boolean)),
];

/** @param {string} line */
function takesChoice(line) {
	const [label, meaning, command] = tableRowCells(line).map((c) =>
		c.replaceAll("`", ""),
	);
	if (!label?.startsWith("takes:") || !meaning) return "";
	const what = `${meaning.charAt(0).toLowerCase()}${meaning.slice(1)}`.replace(
		/\.$/,
		"",
	);
	const slash = command?.startsWith("/") ? command.split(" ")[0] : "";
	return slash ? `${label} (${slash} — ${what})` : `${label} (${what})`;
}

/**
 * @param {PlacementContext} ctx
 * @returns {PlacementRules}
 */
function readRules(ctx) {
	const { ruleOrFallback } = require("./guard-verdict.js");
	let unplacedRead = true;
	let vocabularyRead = true;
	const unplaced = ruleOrFallback(
		ctx,
		"issue-parent-unplaced",
		"An issue with no parent sits outside every map",
		() => {
			unplacedRead = false;
		},
	);
	const vocabulary = ruleOrFallback(
		ctx,
		"takes-value-vocabulary",
		"Every issue carries one takes: label",
		() => {
			vocabularyRead = false;
		},
	);
	return {
		orphanWhy:
			(unplacedRead && unplaced.slice(0, unplaced.indexOf(". ") + 1)) ||
			unplaced,
		takesChoices:
			(vocabularyRead &&
				vocabulary.split("\n").map(takesChoice).filter(Boolean).join(", ")) ||
			vocabulary.replace(/\.$/, ""),
	};
}

/**
 * @param {string} parent
 * @param {string} child
 */
const linkLine = (parent, child) =>
	`scripts/link-sub-issue.sh ${parent} ${child} — it resolves the database id, POSTs it as a number and verifies from the parent side.`;

const CARD_OR_CROSS_CUTTING =
	'carries a roadmap card (a "<card-id> — …" title) or is cross-cutting work with no single originator';

/** @param {string} name */
const issueOfName = (name) => /^[A-Za-z]+ +(\d+):/.exec(name)?.[1] ?? "";

/**
 * @param {string} subject
 * @param {PlacementContext} ctx
 */
function createsIssue(subject, ctx) {
	let creates = false;
	walkCommands(
		parseCommand(subject, [], ctx.vars),
		(cmd) => {
			creates ||= ghRuns(cmd).some(
				({ gh }) => gh.args[0] === "issue" && gh.args[1] === "create",
			);
		},
		{ ...ctx, judged: null },
	);
	return creates;
}

/**
 * @param {boolean} place
 * @param {PlacementRules} rules
 */
function backgroundedAsk(place, rules) {
	const ask = `You ran \`gh issue create\`, but this hook cannot see which issue it made: the call was backgrounded, so its output is the job stub rather than the issue URL. Read the number from the job's output file, then give it a takes: label — ${TAKES_FIELD}. Pick one: ${rules.takesChoices}.`;
	const placing = place
		? ` Place it too: ${rules.orphanWhy} Make it a sub-issue of whichever issue spawned it, or say in its body that it is deliberately standalone. To link once you have the number: ${linkLine("<parent>", "<child>")}`
		: "";
	return `${ask}${placing} Rules: docs/agents/triage-labels.md and docs/agents/issue-tracker.md, "Placing a new issue".`;
}

/**
 * @param {string} iss
 * @param {IssueView} view
 * @param {string} sessionIssue
 * @param {string[]} mine
 */
function familyAsk(iss, view, sessionIssue, mine) {
	if (CARD_TITLE.test(view.title)) return null;
	const has = (/** @type {string} */ l) => view.labels.includes(l);
	// #578
	if (
		mine.some((l) => l.startsWith("wayfinder:")) &&
		!view.labels.some((l) => l.startsWith("wayfinder:")) &&
		!has("kind:spec") &&
		!has("kind:brief")
	)
		return `#${iss} carries no label. Its parent-to-be sits under a wayfinder map (#${sessionIssue} is labelled: ${mine.join(" ")}), so it needs a wayfinder:<type> — research (AFK, resolved by a /research subagent), prototype (build a rough artefact to react to), grilling (a conversation, the default), or task (manual work that unblocks a decision). A build, whose resolution is a commit delivering the destination, takes wayfinder:task, kind:ticket and takes:implement, so /implement takes it off the frontier. pick-next.js sorts an unlabelled grilling ticket as a repo-writer. Apply it: gh issue edit ${iss} --add-label wayfinder:<type>, or for a build gh issue edit ${iss} --add-label wayfinder:task,kind:ticket,takes:implement. Rules: docs/agents/triage-labels.md.`;
	if (mine.includes("kind:spec") && !has("kind:ticket"))
		return `#${iss} carries no label. #${sessionIssue} is a spec, so a ticket under it takes kind:ticket. Apply it: gh issue edit ${iss} --add-label kind:ticket. Rules: docs/agents/triage-labels.md.`;
	return null;
}

/**
 * @param {string} iss
 * @param {IssueView | null} view
 * @param {PlacementRules} rules
 */
function takesAsk(iss, view, rules) {
	const how = `Pick one — ${rules.takesChoices}. Apply it: gh issue edit ${iss} --add-label takes:<value>. Rules: docs/agents/triage-labels.md.`;
	if (!view)
		return `If #${iss} carries no takes: label yet, add one — it is ${TAKES_FIELD}. ${how}`;
	if (!view.labels.some((l) => l.startsWith("takes:")))
		return `#${iss} carries no takes: label, which is ${TAKES_FIELD}. ${how}`;
	return null;
}

/**
 * @param {string} created
 * @param {string} sessionIssue
 * @param {PlacementRules} rules
 */
function placeAsk(created, sessionIssue, rules) {
	const link = `To link: ${linkLine("<parent>", created)} Rules: docs/agents/issue-tracker.md, "Placing a new issue".`;
	const opening = `Place it before anything else: ${rules.orphanWhy}`;
	if (!sessionIssue)
		return `You created #${created}. ${opening} If it was spawned by another issue — split out of it, or surfaced while implementing it — make it that issue's sub-issue, or that issue's own parent's where it is takes:implement, takes:human or a map question (#5915). If it ${CARD_OR_CROSS_CUTTING}, leave it standalone and say so in its body. ${link}`;
	return `You created #${created} while working #${sessionIssue}. ${opening} Choose one — (a) #${created} exists because of #${sessionIssue} (split out of it, surfaced while implementing it) → make it a sub-issue of #${sessionIssue} where #${sessionIssue} takes children (a spec, map, brief or takes:children), else give it #${sessionIssue}'s own parent — a takes:implement, takes:human or map question with a child is held back as a container (#5915); (b) #${created} is peer work that #${sessionIssue}'s own parent owns, not caused by #${sessionIssue} → give it that same parent (gh api repos/{owner}/{repo}/issues/${sessionIssue} --jq .parent_issue_url); (c) #${created} ${CARD_OR_CROSS_CUTTING} → leave it standalone and say so in its body. ${link}`;
}

/**
 * @param {[string, ...string[]]} created
 * @param {boolean} place
 * @param {PlacementRules} rules
 * @param {PlacementContext} ctx
 */
function createdAsk(created, place, rules, ctx) {
	const sessionIssue = issueOfName(ctx.sessionName(ctx.session));
	const mine = sessionIssue
		? (ctx.viewIssue(sessionIssue, "labels", SESSION_VIEW_MS)?.labels ?? [])
		: [];
	/** @type {string[]} */
	const family = [];
	/** @type {string[]} */
	const takes = [];
	for (const iss of created.slice(0, MAX_ASK)) {
		const view = ctx.viewIssue(iss, "title,labels", ISSUE_VIEW_MS);
		const f =
			view && mine.length > 0 ? familyAsk(iss, view, sessionIssue, mine) : null;
		if (f) family.push(f);
		const t = takesAsk(iss, view, rules);
		if (t) takes.push(t);
	}
	const overflow = created.slice(MAX_ASK);
	if (overflow.length > 0)
		takes.push(
			`Also created by this call: ${overflow.map((n) => `#${n}`).join(", ")}. Check each carries a takes: label — this hook stopped looking after ${MAX_ASK} to stay inside its own timeout, so it does not know whether they do.`,
		);
	return [
		place ? placeAsk(created[0], sessionIssue, rules) : "",
		family.join("\n"),
		takes.join("\n"),
	]
		.filter(Boolean)
		.join("\n\n");
}

/**
 * @param {string} subject
 * @param {PlacementContext} ctx
 */
function decide(subject, ctx) {
	if (ctx.tool !== "Bash" || !createsIssue(subject, ctx)) return null;
	const created = createdIn(outputOf(ctx.response));
	const [first, ...rest] = created;
	if (first === undefined && !backgrounded(ctx.response)) return null;
	const promptId = ctx.promptId || ctx.session;
	const place = !promptId || ctx.claimFirstInPrompt(promptId);
	const rules = readRules(ctx);
	if (first === undefined)
		return { context: ctx.corePaths(backgroundedAsk(place, rules)) };
	const text = createdAsk([first, ...rest], place, rules, ctx);
	return text ? { context: ctx.corePaths(text) } : null;
}

module.exports = { field: "command", noun: "new-issue placement", decide };
