const {
	isBodyField,
	isGraphql,
	isIssueEndpoint,
	mutationArgs,
	scanApi,
	scanGraphql,
} = require("./gh-api-call.js");
const { ISSUE_VALUE_FLAGS } = require("./gh-issue-ref.js");
const { perCommand } = require("./per-command.mts");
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
 * @typedef {import("./gh-api-call.js").ApiCall} ApiCall
 * @typedef {{ call: ApiCall, graphql: ReturnType<typeof scanGraphql>,
 *   mutation: ReturnType<typeof mutationArgs> }} ApiScan
 * @typedef {ReturnType<typeof ghRuns>[number] & { api: ApiScan | null }} GhScan
 * @typedef {{ parsed: Parsed, ctx: BodyContext, warning: string,
 *   scansOf: (cmd: Command) => GhScan[] }} Run
 */

/**
 * @param {string} command
 * @param {BodyContext} ctx
 * @returns {Decision | null}
 */
function decide(command, ctx) {
	const parsed = parseCommand(command, ctx.vars);
	/** @type {Run} */
	const run = {
		parsed,
		ctx,
		warning: "",
		scansOf: perCommand(
			/** @param {Command} cmd */ (cmd) => scanGhRuns(parsed.spans, cmd),
		),
	};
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

If it writes a **Reached by:** line, that line also skips the helper's reach check against your session's transcript (workflow-core#7262), so pick-next.js would rank its bug urgent unverified.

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
	run.scansOf(cmd).some(({ gh, api }) => {
		const [sub, verb] = gh.args;
		if (sub === "issue") return verb === "edit" && editsBody(gh.args.slice(2));
		if (api === null) return false;
		const { call, mutation } = api;
		return (
			isGraphql(call.endpoint) ||
			call.method.toUpperCase() === "PATCH" ||
			unread(call.method) ||
			mutation !== null
		);
	});

/**
 * @param {string[]} spans
 * @param {Command} cmd
 * @returns {GhScan[]}
 */
function scanGhRuns(spans, cmd) {
	return ghRuns(cmd).map((ghRun) => {
		if (ghRun.gh.args[0] !== "api") return { ...ghRun, api: null };
		const call = scanApi(ghRun.gh.args.slice(1), spans);
		const graphql = scanGraphql(call.fields, spans);
		const mutation = mutationArgs(graphql.query, "updateIssue");
		return { ...ghRun, api: { call, graphql, mutation } };
	});
}

/**
 * @param {Run} run
 * @param {Command} cmd
 */
function judge(run, cmd) {
	for (const { gh, segment, api } of run.scansOf(cmd)) {
		const [sub, verb] = gh.args;
		const echoed = { segment, spans: cmd.spans };
		if (sub === "issue" && verb === "edit" && editsBody(gh.args.slice(2)))
			refuseClobber(run, echoed);
		else if (api !== null) judgeApi(run, echoed, api);
	}
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {ApiScan} api
 */
function judgeApi(run, echoed, { call, graphql, mutation }) {
	const hiddenInput = judgeMutation(run, echoed, mutation);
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
 * @param {ApiScan["mutation"]} mutation
 * @returns {boolean}
 */
function judgeMutation(run, echoed, mutation) {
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
