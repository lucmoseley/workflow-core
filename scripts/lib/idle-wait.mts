import path from "node:path";
import type { CoreContext } from "./core-contract.js";
import { SHA_SHAPE } from "./git.js";
import { ruleOrFallback } from "./guard-verdict.js";
import { isBackgroundJob } from "./job-paths.js";
import { escapeRe } from "./regex-group.mts";
import { PARENT_WAKE } from "./wait-text.js";

const SLEEP_RE = /(?:^|[\s;&|(!{'"])sleep\s/;
const SAME_COMMAND = "(?:&(?!&)|[^;&|\\n])*";
const LANDING_WAIT_RE = new RegExp(
	`landing-status\\.js\\b${SAME_COMMAND}?\\s--wait\\b${SAME_COMMAND}`,
	"g",
);
const STEP_FLAG_RE = /\s--for[\s=]/;
const STATUS_RE = /landing-status\.js\b/;
const ON_MAIN_RE =
	/--is-ancestor\s([^;|\n]*?)\s["']?(?:(?:refs\/remotes\/)?origin\/\S|FETCH_HEAD\b)/g;
const SHA_RE = new RegExp(`(?<![\\w./-])${SHA_SHAPE}(?![\\w./-])`, "g");
const QUOTED_OPERAND_RE = new RegExp(
	`(["'])([^"'\\s]*/tasks/[^"'\\s]+\\.output|(?:refs/remotes/)?origin/[\\w./-]+|FETCH_HEAD|${SHA_SHAPE})\\1`,
	"g",
);
const PARAM_RE = /\$\{?([A-Za-z_]\w*)/g;
const ASSIGN_RE = /(?:^|[\s;&|(])([A-Za-z_]\w*)=(\S*)/g;
const SUBJECT_RE = /landing-status\.js|--is-ancestor|\/tasks\//;
// guess, workflow-core#8307
const EXCERPT_CAP = 200;

const SCRIPTS = path.resolve(import.meta.dirname, "..");

export interface PollCommand {
	written: string;
	text: string;
	loops: { body: string }[];
}

export interface IdleWaitPorts {
	readOwnCommits: (session: string) => string[];
}

type IdleWaitContext = Pick<
	CoreContext,
	| "session"
	| "agent"
	| "env"
	| "ruleText"
	| "corePaths"
	| "scriptPath"
	| "docPath"
> &
	IdleWaitPorts;

export const hasIdleSubject = (written: string): boolean =>
	SUBJECT_RE.test(written);

export const unquoteOperands = (written: string): string =>
	written.replace(QUOTED_OPERAND_RE, "$2");

const excerpt = (text: string): string =>
	text.trim().replace(/\s+/g, " ").slice(0, EXCERPT_CAP);

function polledShas(operand: string, written: string): string[] {
	const literal = operand.match(SHA_RE);
	if (literal) return literal;
	return [...operand.matchAll(PARAM_RE)].flatMap(([, name]) =>
		[
			...written.matchAll(
				new RegExp(`\\b${name}(?:=|\\s+in\\s)([^;&|\\n]*)`, "g"),
			),
		].flatMap(([, value]) => value?.match(SHA_RE) ?? []),
	);
}

function isOwnPoll(
	body: string,
	written: string,
	readOwn: () => string[],
): boolean {
	return [...body.matchAll(ON_MAIN_RE)].some(([, operand]) => {
		const shas = polledShas(operand ?? "", written);
		if (shas.length === 0) return true;
		const own = readOwn();
		return shas.some((sha) => own.some((commit) => commit.startsWith(sha)));
	});
}

function landingPoll(
	{ written, text, loops }: PollCommand,
	ctx: IdleWaitContext,
): string | null {
	for (const [wait] of text.matchAll(LANDING_WAIT_RE))
		if (!STEP_FLAG_RE.test(wait)) return wait;
	let own: string[] | null = null;
	const readOwn = () => {
		own ??= ctx.readOwnCommits(ctx.session);
		return own;
	};
	for (const { body } of loops)
		if (STATUS_RE.test(body) || isOwnPoll(body, written, readOwn)) return body;
	return null;
}

function taskOutputReader(
	text: string,
	session: string,
): (part: string) => boolean {
	if (!session) return () => false;
	const outputRe = new RegExp(
		`/${escapeRe(session)}/tasks/[^/\\s'"]+\\.output`,
	);
	const names = [...text.matchAll(ASSIGN_RE)].flatMap(([, name, value]) =>
		name && outputRe.test(value ?? "") ? [name] : [],
	);
	const outputVarRe =
		names.length > 0 ? new RegExp(`\\$\\{?(?:${names.join("|")})\\b`) : null;
	return (part) => outputRe.test(part) || (outputVarRe?.test(part) ?? false);
}

function taskPoll(
	{ text, loops }: PollCommand,
	session: string,
): string | null {
	const mentionsOutput = taskOutputReader(text, session);
	if (!mentionsOutput(text)) return null;
	const polled = loops.find(({ body }) => mentionsOutput(body));
	if (polled) return polled.body;
	let outside = text;
	for (const { body } of loops)
		outside = outside.replace(body.trim(), () => "");
	return SLEEP_RE.test(outside) && mentionsOutput(outside) ? outside : null;
}

function landingReason(poll: string, ctx: IdleWaitContext): string {
	const rule = ruleOrFallback(
		ctx,
		"job-holds-turn",
		"A background job never ends its turn on `waiting:`: it holds the turn " +
			"until what it launched reports, waiting in the foreground only once " +
			"no other work is left",
	);
	return `This background job waits for its own queued commits to reach \`main\` — \`${excerpt(poll)}\`.

Instead: go on with work that does not need them there, then end the job as the rule's "queued commits" line says; a drop goes to the lander's own ticket.
Where your next step needs them on \`main\`: \`timeout 540 node ${SCRIPTS}/landing-status.js --wait --for "<that step>"\` in the foreground, re-run until it reports.
Another session's commit: name its sha literally in the loop and it passes.

${rule}`;
}

function taskReason(poll: string, ctx: IdleWaitContext): string {
	const route =
		ctx.agent || isBackgroundJob(ctx.env)
			? `keep working while work independent of it remains; once idle, \`node ${SCRIPTS}/in-flight-runs.js wait <its output file>\` in the foreground with \`timeout: 600000\`, which returns the moment the task exits`
			: `keep working or end the turn: ${PARENT_WAKE}`;
	return `This sleeps on a background task's output file — \`${excerpt(poll)}\`.

Instead: ${route}. Then read the file, with no sleep. A server's readiness: poll its port.`;
}

export function idleDenial(
	command: PollCommand,
	ctx: IdleWaitContext,
): { deny: string } | null {
	if (isBackgroundJob(ctx.env)) {
		const poll = landingPoll(command, ctx);
		if (poll) return { deny: ctx.corePaths(landingReason(poll, ctx)) };
	}
	const poll = taskPoll(command, ctx.session);
	return poll ? { deny: ctx.corePaths(taskReason(poll, ctx)) } : null;
}
