const { ISSUE_VALUE_FLAGS, issueWord, repoOf } = require("./gh-issue-ref.js");
const { ghRuns, parseCommand, walkCommands } = require("./shell-parse.js");
const { literal, scanFlags } = require("./shell-words.js");

/**
 * @typedef {object} ClaimPorts
 * @property {string} session
 * @property {Record<string, string | undefined>} env
 * @property {string} root
 * @property {(dir: string) => string} originUrl
 * @property {(issue: string, sessionId: string) => void} claimIssue
 * @property {(issue: string, sessionId: string) => void} releaseIssue
 * @typedef {import("./kit-context.js").KitContext & ClaimPorts} ClaimContext
 */

/**
 * @param {string[]} words
 * @param {string[]} spans
 * @param {string} spec
 * @param {() => string} origin
 * @returns {string[] | null}
 */
function localIssues(words, spans, spec, origin) {
	/** @type {string[]} */
	const issues = [];
	let scoped = false;
	scanFlags(spec, words, (kind, { name, value }) => {
		const repoFlag = name === "-R" || name === "--repo";
		if ((kind === "opt" || kind === "dangling") && repoFlag) scoped = true;
		else if (kind === "arg") {
			const ref = issueWord(value, spans);
			if (ref && (ref.repo === "" || ref.repo === origin()))
				issues.push(ref.number);
		}
	});
	return scoped ? null : issues;
}

/**
 * @typedef {{ sub: "edit" | "close", wants: (words: string[], spans: string[]) => boolean,
 *   act: (issue: string, sessionId: string) => void }} Limb
 */

/**
 * @param {ClaimContext} ctx
 * @returns {Limb[]}
 */
const limbs = (ctx) => [
	{
		sub: "edit",
		wants: (args, spans) => {
			let me = false;
			scanFlags(ISSUE_VALUE_FLAGS.edit, args, (kind, { name, value }) => {
				if (kind === "opt" && name === "--add-assignee")
					me ||= `,${literal(value, spans).text},`.includes(",@me,");
			});
			return me;
		},
		act: ctx.claimIssue,
	},
	{ sub: "close", wants: () => true, act: ctx.releaseIssue },
];

/**
 * @param {import("./shell-words.js").GhCall} gh
 * @param {string[]} spans
 * @param {Limb[]} recorders
 * @param {{ sessionId: string, origin: () => string }} at
 */
function recordCall(gh, spans, recorders, { sessionId, origin }) {
	if (gh.repo !== null || gh.args[0] !== "issue") return;
	const args = gh.args.slice(2);
	for (const { sub, wants, act } of recorders) {
		if (gh.args[1] !== sub || !wants(args, spans)) continue;
		for (const n of localIssues(args, spans, ISSUE_VALUE_FLAGS[sub], origin) ??
			[])
			act(n, sessionId);
	}
}

/**
 * @param {string} subject
 * @param {ClaimContext} ctx
 * @returns {null}
 */
function decide(subject, ctx) {
	if ((ctx.tool ?? "Bash") !== "Bash") return null;
	const sessionId = require("./session-id.js").fromContext(ctx);
	if (!sessionId) return null;
	/** @type {string | undefined} */
	let own;
	const origin = () => {
		own ??= repoOf(ctx.originUrl(ctx.root));
		return own;
	};
	const parsed = parseCommand(subject, [], ctx.vars);
	const recorders = limbs(ctx);
	walkCommands(
		parsed,
		(cmd) => {
			for (const { gh } of ghRuns(cmd))
				recordCall(gh, parsed.spans, recorders, { sessionId, origin });
		},
		{ ...ctx, judged: null },
	);
	return null;
}

module.exports = { field: "command", noun: "issue claim record", decide };
