const fs = require("node:fs");
const path = require("node:path");
const { storeConfigDir } = require("./config-dir.js");
const { apiPath, defaultsToPost, scanApi } = require("./gh-api-call.js");
const { ISSUE_VALUE_FLAGS, issueWord } = require("./gh-issue-ref.js");
const { literal, scanFlags } = require("./shell-words.js");

// #8339: every session posts under the founder's login, so only this ledger
// tells a session's own comment from his answer. Machine-wide and never aged
// out — comment ids are unique across GitHub, and a round can wait weeks.
const LEDGER_NAME = "posted-comments";

const NOT_POSTED = new Set([
	"--edit-last",
	"--delete-last",
	"-e",
	"--editor",
	"-w",
	"--web",
]);

const COMMENTS_PATH = /(?:^|\/)issues\/([0-9]+)\/comments(?:\?|$)/;

/**
 * @param {string[]} rest
 * @param {string[]} spans
 * @returns {string | null}
 */
function issueCommentTarget(rest, spans) {
	let posted = true;
	/** @type {string | null} */
	let n = null;
	scanFlags(ISSUE_VALUE_FLAGS.comment, rest, (kind, word) => {
		if (kind === "flag" && NOT_POSTED.has(word.name)) posted = false;
		else if (kind === "arg" && n === null)
			n = issueWord(word.value, spans)?.number ?? null;
	});
	return posted ? n : null;
}

/**
 * @param {string[]} rest
 * @param {string[]} spans
 * @returns {string | null}
 */
function apiCommentTarget(rest, spans) {
	const call = scanApi(rest, spans);
	const method = literal(call.method, spans);
	const endpoint = literal(call.endpoint, spans);
	if (!method.known || !endpoint.known) return null;
	const posts =
		method.text === ""
			? defaultsToPost(call)
			: method.text.toUpperCase() === "POST";
	return posts
		? (COMMENTS_PATH.exec(apiPath(endpoint.text))?.[1] ?? null)
		: null;
}

/**
 * @param {string[]} args
 * @param {string[]} spans
 * @returns {string | null}
 */
function commentTarget(args, spans) {
	const [group, verb, ...rest] = args;
	if (group === "issue" && verb === "comment")
		return issueCommentTarget(rest, spans);
	return group === "api" ? apiCommentTarget(args.slice(1), spans) : null;
}

/**
 * The id of the one comment a `gh issue comment` or a `gh api` POST to an
 * issue's comments created, read from what it printed; null where the call
 * posts none or its output names no single comment on its own issue.
 * @param {string[]} args gh's argv, after `gh`
 * @param {string[]} spans
 * @param {string} output
 * @returns {number | null}
 */
function postedCommentId(args, spans, output) {
	const n = commentTarget(args, spans);
	if (n === null) return null;
	const ids = new Set(
		[...output.matchAll(/\/(?:issues|pull)\/([0-9]+)#issuecomment-([0-9]+)/g)]
			.filter((m) => m[1] === n)
			.map((m) => Number(m[2])),
	);
	return ids.size === 1 ? ([...ids][0] ?? null) : null;
}

const ledgerFile = () => path.join(storeConfigDir(), LEDGER_NAME);

/**
 * @param {number} id
 * @param {string} [file]
 */
function recordPostedComment(id, file = ledgerFile()) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${id}\n`);
}

/**
 * @param {string[]} args
 * @param {string} output
 */
function notePostedComment(args, output) {
	const id = postedCommentId(args, [], output);
	if (id === null) return;
	try {
		recordPostedComment(id);
	} catch (e) {
		process.stderr.write(
			`posted-comments: comment ${id} was posted but not ledgered, so a later claim may read it as the founder's answer (${String(e)})\n`,
		);
	}
}

/**
 * @param {string} [file]
 * @returns {Set<number>}
 */
function readPostedComments(file = ledgerFile()) {
	let text = "";
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (e) {
		if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
	}
	return new Set(
		text
			.split("\n")
			.filter((l) => /^[0-9]+$/.test(l))
			.map(Number),
	);
}

module.exports = {
	notePostedComment,
	postedCommentId,
	readPostedComments,
	recordPostedComment,
};
