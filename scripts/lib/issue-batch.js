const {
	gh,
	ghAsync,
	parseErrLine,
	parseGhFailureReason,
	parseGhOutput,
} = require("./gh");
const { caught } = require("./caught.js");
const { asObject, objectsOrThrow } = require("./json-shape.mts");

/**
 * @typedef {{repository: Record<string, unknown>, self: string,
 *   errors: Record<string, unknown>[]}} Answer
 * @typedef {{ok: false, error: string, reason: "unreachable"|"broken", cause: unknown}} FailedRead
 * @typedef {{ok: true, self: string, node: unknown, errors: Record<string, unknown>[]}} NodeRead
 * @typedef {{number: number, read: NodeRead | FailedRead}} IssueRead
 * @typedef {{fields: string, chunk: number}} ReadOpts
 */

const ALIAS = /^i\d+$/;

/** @param {number} n */
const aliasOf = (n) => `i${n}`;

/**
 * @param {string} key
 * @param {string} part
 */
const fieldArgs = (key, part) => [
	/^\{(owner|repo)\}$/.test(part) ? "-F" : "-f",
	`${key}=${part}`,
];

/**
 * @param {string} repo
 * @param {readonly number[]} numbers
 * @param {string} fields
 */
function batchArgs(repo, numbers, fields) {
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

/**
 * @param {unknown} body
 * @returns {Answer | null}
 */
function answerIn(body) {
	const b = asObject(body);
	const repository = asObject(asObject(b?.data)?.repository);
	const self = repository?.nameWithOwner;
	if (!repository || typeof self !== "string" || !self) return null;
	const errors =
		b?.errors == null ? [] : objectsOrThrow(b.errors, "GraphQL's errors");
	return { repository, self, errors };
}

/**
 * @param {string} out
 * @returns {Answer}
 */
function readAnswer(out) {
	if (!out.trim()) throw new Error("gh exited 0 having printed nothing");
	const answer = answerIn(parseGhOutput(out));
	if (!answer) throw new Error("gh's GraphQL answer named no repository");
	return answer;
}

/**
 * @param {unknown} e
 * @returns {Answer}
 */
function rescued(e) {
	/** @type {Answer | null} */
	let answer = null;
	try {
		answer = answerIn(JSON.parse(caught(e).stdout ?? ""));
	} catch {
		answer = null;
	}
	if (answer) return answer;
	throw e;
}

/**
 * @param {unknown} e
 * @returns {FailedRead}
 */
const failedRead = (e) => ({
	ok: false,
	error: parseErrLine(e),
	reason: parseGhFailureReason(e),
	cause: e,
});

/**
 * @param {Record<string, unknown>} error
 * @param {string} alias
 */
function bearsOn(error, alias) {
	const at = Array.isArray(error.path) ? error.path : [];
	const named = at[0] === "repository" ? at[1] : undefined;
	return typeof named !== "string" || !ALIAS.test(named) || named === alias;
}

/**
 * @param {readonly number[]} numbers
 * @param {Answer | FailedRead} got
 * @returns {IssueRead[]}
 */
function issueReads(numbers, got) {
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

/**
 * @param {readonly number[]} numbers
 * @param {number} size
 */
function chunksOf(numbers, size) {
	/** @type {number[][]} */
	const out = [];
	for (let at = 0; at < numbers.length; at += size)
		out.push(numbers.slice(at, at + size));
	return out;
}

/**
 * @param {string[]} args
 * @returns {Answer}
 */
function askOnce(args) {
	/** @type {string} */
	let out;
	try {
		out = gh(args);
	} catch (e) {
		return rescued(e);
	}
	return readAnswer(out);
}

/**
 * @param {string[]} args
 * @returns {Promise<Answer>}
 */
async function askOnceAsync(args) {
	/** @type {string} */
	let out;
	try {
		out = await ghAsync(args);
	} catch (e) {
		return rescued(e);
	}
	return readAnswer(out);
}

/**
 * @param {string} repo
 * @param {readonly number[]} numbers
 * @param {ReadOpts} opts
 * @returns {IssueRead[]}
 */
function readIssueNodes(repo, numbers, { fields, chunk }) {
	return chunksOf(numbers, chunk).flatMap((part) => {
		/** @type {Answer | FailedRead} */
		let got;
		try {
			got = askOnce(batchArgs(repo, part, fields));
		} catch (e) {
			got = failedRead(e);
		}
		return issueReads(part, got);
	});
}

/**
 * @param {string} repo
 * @param {readonly number[]} numbers
 * @param {ReadOpts & {retry?: boolean}} opts
 * @returns {Promise<IssueRead[]>}
 */
async function readIssueNodesAsync(
	repo,
	numbers,
	{ fields, chunk, retry = false },
) {
	/** @type {IssueRead[]} */
	const out = [];
	for (const part of chunksOf(numbers, chunk)) {
		const args = batchArgs(repo, part, fields);
		/** @type {Answer | FailedRead} */
		let got;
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

module.exports = { readIssueNodes, readIssueNodesAsync };
