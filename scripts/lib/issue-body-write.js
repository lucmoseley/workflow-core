const {
	isBodyField,
	isGraphql,
	isIssueEndpoint,
	mutationArgs,
	scanApi,
	scanGraphql,
} = require("./gh-api-call.js");
const { ISSUE_VALUE_FLAGS } = require("./gh-issue-ref.js");
const {
	deny,
	ruleOrFallback,
	shown,
	walkVerdict,
} = require("./guard-verdict.js");
const { ghRuns, parseCommand } = require("./shell-parse.js");
const { QUOTED } = require("./shell-words.js");

/**
 * @typedef {import("./guard-verdict.js").Echoed} Echoed
 * @typedef {import("./kit-context.js").KitContext} BodyContext
 * @typedef {import("./shell-parse.js").Command} Command
 * @typedef {import("./shell-parse.js").Parsed} Parsed
 * @typedef {import("./guard-entry.js").Decision} Decision
 * @typedef {{ parsed: Parsed, ctx: BodyContext, warning: string }} Run
 */

/**
 * @param {string} command
 * @param {BodyContext} ctx
 * @returns {Decision | null}
 */
function decide(command, ctx) {
	/** @type {Run} */
	const run = { parsed: parseCommand(command), ctx, warning: "" };
	const stopped = walkVerdict(run.parsed, (cmd) => judge(run, cmd), {
		...ctx,
		judged: (cmd) => isJudged(run, cmd),
	});
	if (stopped !== undefined) return stopped;
	return run.warning
		? { injectRules: [], prelude: ctx.corePaths(run.warning) }
		: null;
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @returns {never}
 */
function refuseClobber(run, echoed) {
	const { ctx } = run;
	const rule = ruleOrFallback(
		ctx,
		"issue-body-clobber",
		"Every issue-body edit goes through node scripts/issue-body.js",
	);
	return deny(
		ctx,
		echoed,
		`This writes an issue body whole, erasing any parallel session's edit: @CMD@\n\n${rule}`,
	);
}

/**
 * @param {Run} run
 * @param {string} cannot
 * @param {string} fine
 * @param {Echoed} echoed
 */
function warnOnce(run, cannot, fine, echoed) {
	if (run.warning) return;
	run.warning = `${cannot}

  ${shown(echoed)}

If it writes the body, it writes it whole and erases any parallel session's edit — GitHub offers no conditional write (mantahostels#128), and that is the 4 August 2026 loss on mantahostels#96. Route a body change through the helper instead:
  node ${run.ctx.scriptPath("issue-body.js")} append <n> --text "…"

${fine}`;
}

/** @param {string[]} args */
function editsBody(args) {
	for (const tok of args) {
		if (tok === "--") return false;
		if (/^--body(-file)?(=|$)/.test(tok)) return true;
		const bundle = !tok.startsWith("--") && tok.length > 1 && tok[0] === "-";
		if (bundle && bundleEditsBody(tok.slice(1))) return true;
	}
	return false;
}

const EDIT_SHORTHANDS = ISSUE_VALUE_FLAGS.edit
	.split(" ")
	.filter((f) => /^-[^-]$/.test(f))
	.map((f) => f.slice(1));

/** @param {string} letters */
function bundleEditsBody(letters) {
	for (const ch of letters) {
		if (ch === "b" || ch === "F") return true;
		if (EDIT_SHORTHANDS.includes(ch)) return false;
	}
	return false;
}

/** @param {string} word */
const unread = (word) => word.includes(QUOTED) || word.includes("$");

/**
 * @param {Run} run
 * @param {Command} cmd
 */
const isJudged = (run, cmd) =>
	ghRuns(cmd).some(({ gh }) => {
		const [sub, verb] = gh.args;
		if (sub === "issue") return verb === "edit" && editsBody(gh.args.slice(2));
		if (sub !== "api") return false;
		const call = scanApi(gh.args.slice(1), run.parsed.spans);
		const { query } = scanGraphql(call.fields, run.parsed.spans);
		return (
			isGraphql(call.endpoint) ||
			call.method.toUpperCase() === "PATCH" ||
			unread(call.method) ||
			mutationArgs(query, "updateIssue") !== null
		);
	});

/**
 * @param {Run} run
 * @param {Command} cmd
 */
function judge(run, cmd) {
	for (const { gh, segment } of ghRuns(cmd)) {
		const [sub, verb] = gh.args;
		const echoed = { segment, spans: cmd.spans };
		if (sub === "issue" && verb === "edit" && editsBody(gh.args.slice(2)))
			refuseClobber(run, echoed);
		else if (sub === "api") judgeApi(run, echoed, gh.args.slice(1));
	}
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string[]} args
 */
function judgeApi(run, echoed, args) {
	const call = scanApi(args, run.parsed.spans);
	const graphql = scanGraphql(call.fields, run.parsed.spans);
	const hiddenInput = judgeMutation(run, echoed, graphql.query);
	if (isGraphql(call.endpoint)) {
		if (graphql.hidden || call.opaque || call.input || hiddenInput)
			warnOnce(
				run,
				"This posts a GraphQL query the guard cannot read in full:",
				"A read-only query is fine; carry on.",
				echoed,
			);
		return;
	}
	judgePatch(run, echoed, call);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} query
 * @returns {boolean}
 */
function judgeMutation(run, echoed, query) {
	const mutation = mutationArgs(query, "updateIssue");
	if (mutation === null) return false;
	if (mutation.includes("body:")) refuseClobber(run, echoed);
	return mutation.includes("input:$");
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {import("./gh-api-call.js").ApiCall} call
 */
function judgePatch(run, echoed, call) {
	const body = call.fields.some((f) => isBodyField(f, run.parsed.spans));
	let hidden;
	if (call.method.toUpperCase() === "PATCH") hidden = false;
	else if (unread(call.method)) hidden = true;
	else return;
	if (!isIssueEndpoint(call.endpoint)) {
		if (!unread(call.endpoint)) return;
		hidden = true;
	}

	if (!hidden && body) refuseClobber(run, echoed);
	if (!(body || call.opaque || call.input)) return;
	warnOnce(
		run,
		"This PATCHes an issue resource directly, and the guard cannot see whether it writes the body:",
		"A field-only PATCH — state, labels, assignees — is fine; carry on.",
		echoed,
	);
}

module.exports = { field: "command", noun: "command", decide };
