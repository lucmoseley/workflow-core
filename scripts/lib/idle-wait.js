const { ruleOrFallback } = require("./guard-verdict.js");
const { isBackgroundJob } = require("./job-paths.js");
const { PARENT_WAIT } = require("./wait-text.js");

const SLEEP_RE = /(?:^|[\s;&|(!{'"])sleep\s/;
const REST = "(?:&(?!&)|[^;&|\\n])*";
const LANDING_WAIT_RE = new RegExp(
	`landing-status\\.js\\b${REST}?\\s--wait\\b${REST}`,
	"g",
);
const NEED_RE = /\s--for[\s=]/;
const STATUS_RE = /landing-status\.js\b/;
const ON_MAIN_RE = /--is-ancestor\s[^;|\n]*?\s["']?origin\/\S/;
const SHA_RE = /(?<![\w./-])[0-9a-f]{7,40}(?![\w./-])/g;
const ASSIGN_RE = /(?:^|[\s;&|(])([A-Za-z_]\w*)=(\S*)/g;

/**
 * @typedef {{ body: string }} PollLoop
 * @typedef {{ isOwnCommit: (session: string, sha: string) => boolean }} IdleWaitPorts
 * @typedef {Pick<import("./core-contract.js").CoreContext,
 *   "session" | "agent" | "env" | "ruleText" | "corePaths" | "scriptPath" | "docPath"> & IdleWaitPorts} IdleWaitContext
 */

/** @param {string} text */
const excerpt = (text) => text.trim().replace(/\s+/g, " ").slice(0, 200);

/**
 * @param {string} written
 * @param {IdleWaitContext} ctx
 */
function waitsOnOwnCommit(written, ctx) {
	const shas = written.match(SHA_RE) ?? [];
	return (
		shas.length === 0 || shas.some((sha) => ctx.isOwnCommit(ctx.session, sha))
	);
}

/**
 * @param {string} written
 * @param {string} text
 * @param {PollLoop[]} loops
 * @param {IdleWaitContext} ctx
 */
function landingPoll(written, text, loops, ctx) {
	for (const [wait] of text.matchAll(LANDING_WAIT_RE))
		if (!NEED_RE.test(wait)) return wait;
	for (const { body } of loops)
		if (
			STATUS_RE.test(body) ||
			(ON_MAIN_RE.test(body) && waitsOnOwnCommit(written, ctx))
		)
			return body;
	return null;
}

/**
 * @param {string} text
 * @param {string} session
 */
function taskOutputReader(text, session) {
	const id = session.replace(/[^\w-]/g, "");
	if (!id) return () => false;
	const file = new RegExp(`/${id}/tasks/[^/\\s'"]+\\.output`);
	const names = [...text.matchAll(ASSIGN_RE)].flatMap(([, name, value]) =>
		name && file.test(value ?? "") ? [name] : [],
	);
	const held =
		names.length > 0 ? new RegExp(`\\$\\{?(?:${names.join("|")})\\b`) : null;
	return (/** @type {string} */ part) =>
		file.test(part) || (held?.test(part) ?? false);
}

/**
 * @param {string} text
 * @param {PollLoop[]} loops
 * @param {string} session
 */
function taskPoll(text, loops, session) {
	const reads = taskOutputReader(text, session);
	if (!reads(text)) return null;
	const polled = loops.find(({ body }) => reads(body));
	if (polled) return polled.body;
	let outside = text;
	for (const { body } of loops)
		outside = outside.replace(body.trim(), () => "");
	return SLEEP_RE.test(outside) && reads(outside) ? outside : null;
}

/** @param {string} poll @param {IdleWaitContext} ctx */
function landingReason(poll, ctx) {
	return `This background job waits for its own queued commits to reach \`main\` — \`${excerpt(poll)}\`.

Instead: go on with work that does not need them there, then end on \`result:\`, naming them queued for the lander, not on \`main\`; a drop goes to the lander's own ticket.
Where your next step needs them on \`main\`: \`timeout 540 node ${ctx.scriptPath("landing-status.js")} --wait --for "<that step>"\` in the foreground, re-run until it reports.
Another session's commit: name its sha literally in the loop and it passes.

${ruleOrFallback(ctx, "job-holds-turn", "A background job does not wait for its queued commits to land")}`;
}

/** @param {string} poll @param {IdleWaitContext} ctx */
function taskReason(poll, ctx) {
	const wait = `\`node ${ctx.scriptPath("in-flight-runs.js")} wait <its output file>\` in the foreground with \`timeout: 600000\`, which returns the moment the task exits`;
	const route =
		ctx.agent || isBackgroundJob(ctx.env)
			? `keep working while work independent of it remains; once idle, ${wait}`
			: `keep working or end the turn: ${PARENT_WAIT}`;
	return `This sleeps on a background task's output file — \`${excerpt(poll)}\` — and the task's own exit is what reports it.

Instead: ${route}. Then read the file, with no sleep.
A subagent's log: \`node ${ctx.scriptPath("watch-artefact.js")} <its artefact> 120 530 --log <output_file>\`. A server's readiness: poll its port.`;
}

/**
 * @param {string} written
 * @param {string} text
 * @param {PollLoop[]} loops
 * @param {IdleWaitContext} ctx
 * @returns {{ deny: string } | null}
 */
function idleDenial(written, text, loops, ctx) {
	if (isBackgroundJob(ctx.env)) {
		const poll = landingPoll(written, text, loops, ctx);
		if (poll) return { deny: ctx.corePaths(landingReason(poll, ctx)) };
	}
	const poll = taskPoll(text, loops, ctx.session);
	return poll ? { deny: ctx.corePaths(taskReason(poll, ctx)) } : null;
}

module.exports = { idleDenial };
