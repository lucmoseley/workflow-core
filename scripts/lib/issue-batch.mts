import { caught } from "./caught.js";
import {
	gh,
	ghAsync,
	parseErrLine,
	parseGhFailureReason,
	parseGhOutput,
} from "./gh.js";
import { asObject, objectsIn, objectsOrThrow } from "./json-shape.mts";

// GraphQL first must be 1-100: https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#node-limit
export const COMMENTS_PAGE = 100;
// guess, workflow-core#7738
export const THREADS_PER_QUERY = 25;

export const buildCommentsField = (fields: string): string =>
	`comments(first: ${COMMENTS_PAGE}) { pageInfo { hasNextPage } nodes { ${fields} } }`;

export function parseWholeThread(
	node: unknown,
): Record<string, unknown>[] | null {
	const comments = asObject(asObject(node)?.comments);
	return asObject(comments?.pageInfo)?.hasNextPage === false
		? objectsIn(comments?.nodes)
		: null;
}

interface Answer {
	repository: Record<string, unknown>;
	self: string;
	errors: Record<string, unknown>[];
}
interface FailedRead {
	ok: false;
	error: string;
	reason: "unreachable" | "broken";
	cause: unknown;
}
interface NodeRead {
	ok: true;
	self: string;
	node: unknown;
	errors: Record<string, unknown>[];
}
interface IssueRead {
	number: number;
	read: NodeRead | FailedRead;
}
interface ReadOpts {
	fields: string;
	chunk: number;
}

const ALIAS = /^i\d+$/;

const aliasOf = (n: number) => `i${n}`;

const fieldArgs = (key: string, part: string) => [
	/^\{(owner|repo)\}$/.test(part) ? "-F" : "-f",
	`${key}=${part}`,
];

function batchArgs(repo: string, numbers: readonly number[], fields: string) {
	const [owner = "", name = ""] = repo.split("/");
	const issues = numbers
		.map((n) => `${aliasOf(n)}: issue(number: ${n}) { ${fields} }`)
		.join(" ");
	return [
		"api",
		"graphql",
		...fieldArgs("owner", owner),
		...fieldArgs("name", name),
		"-f",
		`query=query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner ${issues} } }`,
	];
}

function answerIn(body: unknown): Answer | null {
	const b = asObject(body);
	const repository = asObject(asObject(b?.data)?.repository);
	const self = repository?.nameWithOwner;
	if (!repository || typeof self !== "string" || !self) return null;
	const errors =
		b?.errors == null ? [] : objectsOrThrow(b.errors, "GraphQL's errors");
	return { repository, self, errors };
}

function readAnswer(out: string): Answer {
	if (!out.trim()) throw new Error("gh exited 0 having printed nothing");
	const answer = answerIn(parseGhOutput(out));
	if (!answer) throw new Error("gh's GraphQL answer named no repository");
	return answer;
}

function rescued(e: unknown): Answer {
	let answer: Answer | null = null;
	try {
		answer = answerIn(JSON.parse(caught(e).stdout ?? ""));
	} catch {
		answer = null;
	}
	if (answer) return answer;
	throw e;
}

const failedRead = (e: unknown): FailedRead => ({
	ok: false,
	error: parseErrLine(e),
	reason: parseGhFailureReason(e),
	cause: e,
});

function bearsOn(error: Record<string, unknown>, alias: string) {
	const at = Array.isArray(error.path) ? error.path : [];
	const named = at[0] === "repository" ? at[1] : undefined;
	return typeof named !== "string" || !ALIAS.test(named) || named === alias;
}

function issueReads(
	numbers: readonly number[],
	got: Answer | FailedRead,
): IssueRead[] {
	return numbers.map((number) => {
		if ("ok" in got) return { number, read: got };
		const alias = aliasOf(number);
		return {
			number,
			read: {
				ok: true,
				self: got.self,
				node: got.repository[alias],
				errors: got.errors.filter((e) => bearsOn(e, alias)),
			},
		};
	});
}

export function chunksOf(numbers: readonly number[], size: number) {
	const out: number[][] = [];
	for (let at = 0; at < numbers.length; at += size)
		out.push(numbers.slice(at, at + size));
	return out;
}

function askOnce(args: string[]): Answer {
	let out: string;
	try {
		out = gh(args);
	} catch (e) {
		return rescued(e);
	}
	return readAnswer(out);
}

async function askOnceAsync(args: string[]): Promise<Answer> {
	let out: string;
	try {
		out = await ghAsync(args);
	} catch (e) {
		return rescued(e);
	}
	return readAnswer(out);
}

export function readIssueNodes(
	repo: string,
	numbers: readonly number[],
	{ fields, chunk }: ReadOpts,
): IssueRead[] {
	return chunksOf(numbers, chunk).flatMap((part) => {
		let got: Answer | FailedRead;
		try {
			got = askOnce(batchArgs(repo, part, fields));
		} catch (e) {
			got = failedRead(e);
		}
		return issueReads(part, got);
	});
}

export async function readIssueNodesAsync(
	repo: string,
	numbers: readonly number[],
	{ fields, chunk, retry = false }: ReadOpts & { retry?: boolean },
): Promise<IssueRead[]> {
	const out: IssueRead[] = [];
	for (const part of chunksOf(numbers, chunk)) {
		const args = batchArgs(repo, part, fields);
		let got: Answer | FailedRead;
		try {
			got = await askOnceAsync(args);
		} catch (e) {
			got = failedRead(e);
			if (retry) {
				try {
					got = await askOnceAsync(args);
				} catch (again) {
					got = failedRead(again);
				}
			}
		}
		out.push(...issueReads(part, got));
	}
	return out;
}
