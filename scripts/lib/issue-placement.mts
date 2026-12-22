import { ruleOrFallback } from "./guard-verdict.js";
import { asObject } from "./json-shape.mts";
import type { KitContext } from "./kit-context.js";
import { tableRowCells } from "./markdown-table.mts";
import { ghRuns, parseCommand, walkCommands } from "./shell-parse.js";

export interface IssueView {
	title: string;
	labels: string[];
}
export interface PlacementPorts {
	viewIssue: (n: string, fields: string, timeoutMs: number) => IssueView | null;
	sessionName: (session: string) => string;
	claimFirstInPrompt: (promptId: string) => boolean;
}
interface PlacementRules {
	orphanWhy: string;
	options: string;
	takesChoices: string;
}
interface PlacementContext extends KitContext, PlacementPorts {
	session: string;
}

// workflow-core#5528 guess: a 3s session-issue lookup plus MAX_ASK 2s lookups inside the dispatch's PostToolUse budget
const SESSION_VIEW_MS = 3000;
const ISSUE_VIEW_MS = 2000;
const MAX_ASK = 2;

const TAKES_FIELD = "the field that says which command opens it";

// lucmoseley/mantahostels#437, lucmoseley/mantahostels#442
const BACKGROUNDED = /Command running in background|Output is being written to/;
const CARD_TITLE = /^[a-z0-9][a-z0-9-]* — /;

function outputOf(response: unknown) {
	if (typeof response === "string") return response;
	const r = asObject(response);
	if (!r) return "";
	return typeof r.stdout === "string" || typeof r.stderr === "string"
		? `${r.stdout ?? ""}\n${r.stderr ?? ""}`
		: JSON.stringify(r);
}

const backgrounded = (response: unknown) =>
	!!asObject(response)?.backgroundTaskId ||
	BACKGROUNDED.test(outputOf(response));

function issueOfUrlLine(line: string) {
	const url = line.trim();
	if (!/^https?:\/\//.test(url) || /\s/.test(url)) return "";
	const n = url.slice(url.lastIndexOf("/issues/") + "/issues/".length);
	return url.includes("/issues/") && /^\d+$/.test(n) ? n : "";
}

const createdIn = (out: string) => [
	...new Set(out.split("\n").map(issueOfUrlLine).filter(Boolean)),
];

function parseTakesChoice(line: string) {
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

function parsePlacementOptions(rule: string) {
	const paras = rule.split("\n\n");
	const list = paras.findIndex((p) =>
		p.split("\n").every((l) => l.startsWith("- ")),
	);
	const lead = paras[list - 1];
	if (lead === undefined) return "";
	const cut = lead.lastIndexOf(". ");
	return `${cut < 0 ? lead : lead.slice(cut + 2)}\n${paras[list]}`;
}

function readRules(ctx: PlacementContext): PlacementRules {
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
		options: unplacedRead ? parsePlacementOptions(unplaced) : "",
		takesChoices:
			(vocabularyRead &&
				vocabulary
					.split("\n")
					.map(parseTakesChoice)
					.filter(Boolean)
					.join(", ")) ||
			vocabulary.replace(/\.$/, ""),
	};
}

const linkLine = (parent: string, child: string) =>
	`scripts/link-sub-issue.sh ${parent} ${child} — it resolves the database id, POSTs it as a number and verifies from the parent side.`;

const issueOfName = (name: string) =>
	/^[A-Za-z]+ +(\d+):/.exec(name)?.[1] ?? "";

function createsIssue(subject: string, ctx: PlacementContext) {
	let creates = false;
	walkCommands(
		parseCommand(subject, ctx.vars),
		(cmd) => {
			creates ||= ghRuns(cmd).some(
				({ gh }) => gh.args[0] === "issue" && gh.args[1] === "create",
			);
		},
		{ ...ctx, judged: null },
	);
	return creates;
}

const optionsFor = (rules: PlacementRules, legend: string) =>
	`${rules.options ? `\n\n${rules.options}\n\n` : " "}Here ${legend}; B already exists, so standalone means saying so in its body.`;

function backgroundedAsk(place: boolean, rules: PlacementRules) {
	const ask = `You ran \`gh issue create\`, but this hook cannot see which issue it made: the call was backgrounded, so its output is the job stub rather than the issue URL. Read the number from the job's output file, then give it a takes: label — ${TAKES_FIELD}. Pick one: ${rules.takesChoices}.`;
	const placing = place
		? ` Place it too: ${rules.orphanWhy}${optionsFor(rules, "B is the issue it made, and A whichever issue spawned it, if any")} To link once you have the number: ${linkLine("<parent>", "<child>")}`
		: "";
	return `${ask}${placing} Rules: docs/agents/triage-labels.md and docs/agents/issue-tracker.md, "Placing a new issue".`;
}

function familyAsk(
	iss: string,
	view: IssueView,
	sessionIssue: string,
	mine: string[],
) {
	if (CARD_TITLE.test(view.title)) return null;
	const has = (l: string) => view.labels.includes(l);
	// workflow-core#578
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

function takesAsk(iss: string, view: IssueView | null, rules: PlacementRules) {
	const how = `Pick one — ${rules.takesChoices}. Apply it: gh issue edit ${iss} --add-label takes:<value>. Rules: docs/agents/triage-labels.md.`;
	if (!view)
		return `If #${iss} carries no takes: label yet, add one — it is ${TAKES_FIELD}. ${how}`;
	if (!view.labels.some((l) => l.startsWith("takes:")))
		return `#${iss} carries no takes: label, which is ${TAKES_FIELD}. ${how}`;
	return null;
}

function placeAsk(
	created: string,
	sessionIssue: string,
	rules: PlacementRules,
) {
	const link = `To link: ${linkLine("<parent>", created)} Rules: docs/agents/issue-tracker.md, "Placing a new issue".`;
	const opening = `Place it before anything else: ${rules.orphanWhy}`;
	if (!sessionIssue)
		return `You created #${created}. ${opening}${optionsFor(rules, `B is #${created}, and A whichever issue spawned it, if any`)} ${link}`;
	return `You created #${created} while working #${sessionIssue}. ${opening}${optionsFor(rules, `A is #${sessionIssue} and B is #${created}; A's own parent is gh api repos/{owner}/{repo}/issues/${sessionIssue} --jq .parent_issue_url`)} ${link}`;
}

function createdAsk(
	created: [string, ...string[]],
	place: boolean,
	rules: PlacementRules,
	ctx: PlacementContext,
) {
	const sessionIssue = issueOfName(ctx.sessionName(ctx.session));
	const mine = sessionIssue
		? (ctx.viewIssue(sessionIssue, "labels", SESSION_VIEW_MS)?.labels ?? [])
		: [];
	const family: string[] = [];
	const takes: string[] = [];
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

export function decide(subject: string, ctx: PlacementContext) {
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

export const field = "command";
export const noun = "new-issue placement";
