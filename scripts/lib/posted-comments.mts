import fs from "node:fs";
import path from "node:path";
import { storeConfigDir } from "./config-dir.js";
import { dataOrThrow, readText } from "./file-read.js";
import { apiPath, defaultsToPost, scanApi } from "./gh-api-call.js";
import { ISSUE_VALUE_FLAGS, issueWord } from "./gh-issue-ref.js";
import { literal, scanFlags } from "./shell-words.js";

// #8339
const LEDGER_NAME = "posted-comments";

export const NO_POST = new Set([
	"--edit-last",
	"--delete-last",
	"-e",
	"--editor",
	"-w",
	"--web",
]);

const COMMENTS_PATH = /(?:^|\/)issues\/([0-9]+)\/comments(?:\?|$)/;

function issueCommentTarget(rest: string[], spans: string[]): string | null {
	let posted = true;
	let issue: string | null = null;
	scanFlags(ISSUE_VALUE_FLAGS.comment, rest, (kind, word) => {
		if (kind === "flag" && NO_POST.has(word.name)) posted = false;
		else if (kind === "arg" && issue === null)
			issue = issueWord(word.value, spans)?.number ?? null;
	});
	return posted ? issue : null;
}

function apiCommentTarget(rest: string[], spans: string[]): string | null {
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

function commentTarget(args: string[], spans: string[]): string | null {
	const [group, verb, ...rest] = args;
	if (group === "issue" && verb === "comment")
		return issueCommentTarget(rest, spans);
	return group === "api" ? apiCommentTarget(args.slice(1), spans) : null;
}

function responseUrl(output: string): string | null {
	try {
		const url: unknown = JSON.parse(output.trim())?.html_url;
		return typeof url === "string" ? url : null;
	} catch {
		return null;
	}
}

export function postedCommentId(
	args: string[],
	spans: string[],
	output: string,
): number | null {
	const issue = commentTarget(args, spans);
	if (issue === null) return null;
	const text = responseUrl(output) ?? output;
	const ids = new Set(
		[...text.matchAll(/\/(?:issues|pull)\/([0-9]+)#issuecomment-([0-9]+)/g)]
			.filter((m) => m[1] === issue)
			.map((m) => Number(m[2])),
	);
	return ids.size === 1 ? ([...ids][0] ?? null) : null;
}

const ledgerFile = () => path.join(storeConfigDir(), LEDGER_NAME);

export function recordPostedComment(id: number, file = ledgerFile()) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${id}\n`);
}

export function ledgerCommentFrom(args: string[], output: string) {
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

export function readPostedComments(file = ledgerFile()): Set<number> {
	const text = dataOrThrow(readText(file)) ?? "";
	return new Set(
		text
			.split("\n")
			.filter((l) => /^[0-9]+$/.test(l))
			.map(Number),
	);
}
