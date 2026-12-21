const {
	apiPath,
	defaultsToPost,
	endpointRepo,
	scanApi,
} = require("./gh-api-call.js");
const { bodyFlag, newBody } = require("./gh-body.js");
const { ISSUE_VALUE_FLAGS, issueWord, repoOf } = require("./gh-issue-ref.js");
const { buildAct } = require("./act-line.js");
const { hasRoundMarker } = require("./round-marker.js");
const { literal, scanFlags } = require("./shell-words.js");

/**
 * @typedef {object} ActsPorts
 * @property {string} session
 * @property {Record<string, string | undefined>} env
 * @property {string} home
 * @property {(dir: string) => string} originUrl
 * @property {(path: string) => string | undefined} readFile
 * @property {(act: string, sessionId: string) => void} recordAct
 * @property {(commentId: number) => void} recordComment
 * @typedef {import("./kit-context.js").KitContext & ActsPorts} ActsContext
 * @typedef {Pick<import("./shell-parse.js").GhRun, "gh" | "cwd">} GhCallSite
 */

const NO_POST = new Set([
	"--edit-last",
	"--delete-last",
	"-e",
	"--editor",
	"-w",
	"--web",
]);

const BLOCKED_BY =
	/^repos\/([^/]+)\/([^/]+)\/issues\/([0-9]+)\/dependencies\/blocked_by$/;

/** @typedef {"close" | "comment" | "edit"} IssueSub */

/** @param {string | undefined} sub @returns {sub is IssueSub} */
const isIssueSub = (sub) =>
	sub === "close" || sub === "comment" || sub === "edit";

/**
 * @typedef {object} IssueCall
 * @property {IssueSub} sub
 * @property {import("./shell-words.js").GhRepo | null} named
 * @property {string} urlRepo
 * @property {string[]} issues
 * @property {string[]} takes
 * @property {boolean} blocked
 * @property {boolean} noPost
 * @property {import("./gh-body.js").Body} body
 */

/**
 * @param {IssueCall} call
 * @param {import("./shell-words.js").FlagWord} word
 * @param {import("./gh-body.js").BodyEnv} env
 */
function readOpt(call, word, env) {
	const { name, value } = word;
	const lit = literal(value, env.spans);
	if (name === "-R" || name === "--repo") call.named = lit;
	else if (name === "--add-label") {
		if (lit.known)
			call.takes.push(...lit.text.split(",").filter((p) => /^takes:./.test(p)));
	} else if (name === "--add-blocked-by") call.blocked = true;
	else if (call.sub === "comment") bodyFlag(call.body, word, env);
}

const COMMENT_SPELLING = {
	subcmd: "issue[ \\t\\n\\v\\f\\r]+comment",
	what: "gh issue comment",
};

/** @typedef {Omit<import("./gh-body.js").BodyEnv, "subcmd" | "what">} CallSite */

/**
 * @param {import("./shell-words.js").GhCall} gh
 * @param {CallSite} at
 * @returns {IssueCall | null}
 */
function readIssueCall(gh, at) {
	const env = { ...at, ...COMMENT_SPELLING };
	const [group, sub, ...args] = gh.args;
	if (group !== "issue" || !isIssueSub(sub)) return null;
	/** @type {IssueCall} */
	const call = {
		sub,
		named: gh.repo,
		urlRepo: "",
		issues: [],
		takes: [],
		blocked: false,
		noPost: false,
		body: newBody(),
	};
	scanFlags(ISSUE_VALUE_FLAGS[sub], args, (kind, word) => {
		if (kind === "opt") readOpt(call, word, env);
		else if (kind === "flag" && NO_POST.has(word.name)) call.noPost = true;
		else if (kind === "arg") {
			const ref = issueWord(word.value, env.spans);
			if (!ref) return;
			if (ref.repo) call.urlRepo = ref.repo;
			call.issues.push(ref.number);
		}
	});
	return call;
}

/**
 * @param {import("./shell-words.js").GhCall} gh
 * @param {CallSite} at
 */
const readComment = (gh, at) =>
	gh.args[0] === "issue" && gh.args[1] === "comment"
		? readIssueCall(gh, at)
		: null;

/**
 * #6663
 * @param {IssueCall} call
 * @param {() => string} cwdRepo
 * @returns {string}
 */
function issueRepo({ urlRepo, named }, cwdRepo) {
	if (urlRepo) return urlRepo;
	if (named === null) return cwdRepo();
	return named.known ? repoOf(named.text) : "";
}

/**
 * @param {string[]} args
 * @param {string[]} spans
 * @param {() => string} cwdRepo
 */
function blockedByPost(args, spans, cwdRepo) {
	const call = scanApi(args, spans);
	const method = literal(call.method, spans);
	if (!method.known) return null;
	if (
		method.text === ""
			? !defaultsToPost(call)
			: method.text.toUpperCase() !== "POST"
	)
		return null;
	const endpoint = literal(call.endpoint, spans);
	if (!endpoint.known) return null;
	const n = BLOCKED_BY.exec(apiPath(endpoint.text))?.[3];
	if (n === undefined) return null;
	const repo = endpointRepo(endpoint.text);
	if (repo === null) return null;
	const named = repo || cwdRepo();
	return named ? { repo: named, n } : null;
}

/**
 * @param {string} output
 * @param {string} named
 */
function isAlreadyClosed(output, named) {
	const at = output.indexOf(named);
	return (
		at >= 0 && output.slice(at + named.length).includes("is already closed")
	);
}

/**
 * @param {IssueCall} call
 * @param {string} repo
 * @param {string} output
 * @returns {{ act: string, body?: string }[]}
 */
function issueActs(call, repo, output) {
	const { sub, issues, body } = call;
	if (sub === "close")
		return issues
			.filter((n) => !isAlreadyClosed(output, `${repo}#${n} `))
			.map((n) => ({ act: buildAct("close", repo, n) }));
	if (sub === "comment")
		return call.noPost || body.hidden || !body.given
			? []
			: issues.map((n) => ({
					act: buildAct("round", repo, n),
					body: body.text,
				}));
	return issues.flatMap((n) => [
		...call.takes.map((t) => ({ act: buildAct("relabel", repo, n, t) })),
		...(call.blocked ? [{ act: buildAct("block", repo, n) }] : []),
	]);
}

/**
 * @param {GhCallSite} call
 * @param {{ subject: string, spans: string[], output: string, ctx: ActsContext }} at
 * @returns {{ act: string, body?: string }[]}
 */
function commandActs({ gh, cwd }, { subject, spans, output, ctx }) {
	const cwdRepo = () => repoOf(ctx.originUrl(cwd || ctx.fallbackCwd));
	if (gh.args[0] === "api") {
		const edge = blockedByPost(gh.args.slice(1), spans, cwdRepo);
		return edge ? [{ act: buildAct("block", edge.repo, edge.n) }] : [];
	}
	const call = readIssueCall(gh, {
		spans,
		subject,
		cwd,
		home: ctx.home,
		readFile: ctx.readFile,
	});
	if (!call) return [];
	if (call.body.fault) ctx.log(`${call.body.fault} — no round recorded`);
	const repo = issueRepo(call, cwdRepo);
	return repo ? issueActs(call, repo, output) : [];
}

/**
 * @param {GhCallSite} call
 * @param {{ subject: string, spans: string[], output: string, ctx: ActsContext }} at
 * @returns {string[]}
 */
function recordedActs(call, at) {
	return commandActs(call, at)
		.filter(({ body }) => body === undefined || hasRoundMarker(body))
		.map(({ act }) => act);
}

module.exports = { readComment, recordedActs };
