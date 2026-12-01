const {
	ghAsync,
	ghGetRetrying,
	retryingOnce,
	mapLimit,
	ISSUE_READ_CONCURRENCY,
} = require("./gh");
const { caught, orFallback } = require("./caught.js");
const { parseRepoOfUrl } = require("./issue-ref.mts");
const {
	asObject,
	labelNames,
	objectsOrThrow,
	stringMembers,
	stringOrEmpty,
} = require("./json-shape.mts");

// guess, workflow-core#5097
const BATCH = 100;
// guess, workflow-core#5097
const BLOCKERS = 25;
// https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api
const CHILDREN = 100;
// https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api
const LABELS = 100;

/** @typedef {"blockedBy" | "subIssues"} Connection */
/**
 * @typedef {{repo: string|null, number: number, state: string, title: string,
 *   url: string, body: string, labels: string[]}} LinkRow
 */
/**
 * @typedef {{ok: true, self: string, state: "open"|"closed"|null, body: string,
 *   links: Partial<Record<Connection, LinkRow[]>>}
 *   | {ok: false, error: string, reason: "unreachable"|"broken"}} LinksRead
 */
/** @type {Record<Connection, string>} */
const REST_TAIL = {
	blockedBy: "dependencies/blocked_by",
	subIssues: "sub_issues",
};

/** @param {number[]} numbers */
const buildQuery = (numbers) =>
	"query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner " +
	numbers
		.map(
			(n) =>
				`i${n}: issue(number: ${n}) { state body blockedBy(first: ${BLOCKERS}) { totalCount nodes { number state title url body repository { nameWithOwner } labels(first: ${LABELS}) { nodes { name } } } } subIssues(first: ${CHILDREN}) { totalCount nodes { number state repository { nameWithOwner } } } }`,
		)
		.join(" ") +
	" } }";

/**
 * @param {unknown} raw
 * @returns {LinkRow | null}
 */
function parseRestRow(raw) {
	const i = asObject(raw);
	if (!i || typeof i.number !== "number" || typeof i.state !== "string")
		return null;
	return {
		repo: parseRepoOfUrl(stringOrEmpty(i.repository_url)),
		number: i.number,
		state: i.state,
		title: stringOrEmpty(i.title),
		url: stringOrEmpty(i.html_url),
		labels: labelNames(i.labels),
		body: stringOrEmpty(i.body),
	};
}

/**
 * @param {unknown} raw
 * @returns {LinkRow | null}
 */
function parseNodeRow(raw) {
	const n = asObject(raw);
	if (!n || typeof n.number !== "number") return null;
	const repo = asObject(n.repository)?.nameWithOwner;
	const labelNodes = asObject(n.labels)?.nodes;
	const what = `#${n.number}'s labels`;
	const labelRows =
		labelNodes === undefined
			? []
			: orFallback(() => objectsOrThrow(labelNodes, what), null);
	if (!labelRows) return null;
	return {
		repo: typeof repo === "string" ? repo : null,
		number: n.number,
		state: String(n.state).toLowerCase(),
		title: stringOrEmpty(n.title),
		url: stringOrEmpty(n.url),
		labels: stringMembers(labelRows.map((l) => l.name)),
		body: stringOrEmpty(n.body),
	};
}

/**
 * @param {unknown[]} raws
 * @param {(raw: unknown) => LinkRow | null} parse
 * @returns {LinkRow[] | null}
 */
function parseAll(raws, parse) {
	/** @type {LinkRow[]} */
	const rows = [];
	for (const raw of raws) {
		const row = parse(raw);
		if (!row) return null;
		rows.push(row);
	}
	return rows;
}

/**
 * @param {unknown} raw
 * @returns {LinkRow[]|null}
 */
function rowsOf(raw) {
	const conn = asObject(raw);
	if (!conn || typeof conn.totalCount !== "number") return null;
	if (!Array.isArray(conn.nodes)) return null;
	return conn.totalCount > conn.nodes.length
		? null
		: parseAll(conn.nodes, parseNodeRow);
}

/**
 * @param {string} key
 * @param {string} part
 */
const fieldArgs = (key, part) => [
	/^\{(owner|repo)\}$/.test(part) ? "-F" : "-f",
	`${key}=${part}`,
];

/**
 * @param {string} out
 * @returns {(Record<string, unknown> & {nameWithOwner: string}) | null}
 */
function repositoryIn(out) {
	try {
		const repository = asObject(
			asObject(asObject(JSON.parse(out))?.data)?.repository,
		);
		const self = repository?.nameWithOwner;
		return repository && typeof self === "string" && self
			? { ...repository, nameWithOwner: self }
			: null;
	} catch {
		return null;
	}
}

/**
 * @param {string} repo
 * @param {number[]} numbers
 */
function readRepositoryBatch(repo, numbers) {
	const [owner = "", name = ""] = repo.split("/");
	const args = [
		"api",
		"graphql",
		...fieldArgs("owner", owner),
		...fieldArgs("name", name),
		"-f",
		`query=${buildQuery(numbers)}`,
	];
	return retryingOnce(async () => {
		/** @type {string} */
		let out;
		try {
			out = await ghAsync(args);
		} catch (e) {
			const rescued = repositoryIn(caught(e).stdout ?? "");
			if (rescued) return rescued;
			throw e;
		}
		if (!out.trim()) throw new Error("gh exited 0 having printed nothing");
		const repository = repositoryIn(out);
		if (!repository) throw new Error("gh's GraphQL answer named no repository");
		return repository;
	});
}

/**
 * @param {string} repo
 * @param {number} n
 * @param {Connection} connection
 * @param {{strict?: boolean}} [opts]
 * @returns {Promise<{ok: true, rows: LinkRow[]} | {ok: false, error: string, reason: "unreachable"|"broken"}>}
 */
async function readRestLinks(repo, n, connection, { strict = false } = {}) {
	const r = await ghGetRetrying(
		`repos/${repo}/issues/${n}/${REST_TAIL[connection]}`,
		{ strict },
	);
	if (!r.ok) return r;
	const rows = parseAll(r.out, parseRestRow);
	return rows
		? { ok: true, rows }
		: {
				ok: false,
				error: "GitHub listed a row that is not an issue",
				reason: "broken",
			};
}

/**
 * @param {unknown} v
 * @returns {"open" | "closed" | null}
 */
function parseState(v) {
	const state = typeof v === "string" ? v.toLowerCase() : "";
	return state === "open" || state === "closed" ? state : null;
}

/**
 * @param {string} repo
 * @param {{item: {number: number}, alias: unknown, self: string}} answered
 * @param {{want: Connection[], strict: boolean}} opts
 * @returns {Promise<LinksRead>}
 */
async function completeRead(repo, { item, alias, self }, { want, strict }) {
	const n = item.number;
	const node = asObject(alias);
	/** @type {Partial<Record<Connection, LinkRow[]>>} */
	const links = {};
	for (const connection of want) {
		const inline = rowsOf(node?.[connection]);
		if (inline) {
			links[connection] = inline;
			continue;
		}
		const r = await readRestLinks(repo, n, connection, { strict });
		if (!r.ok) return r;
		links[connection] = r.rows;
	}
	const state = parseState(node?.state);
	return { ok: true, self, state, body: stringOrEmpty(node?.body), links };
}

/**
 * @template {{number: number}} T
 * @param {string} repo
 * @param {T[]} items
 * @param {{want: Connection[], strict?: boolean}} opts
 * @returns {Promise<{item: T, read: LinksRead}[]>}
 */
async function readLinksMany(repo, items, { want, strict = false }) {
	/** @type {({item: T, read: LinksRead} | {item: T, alias: unknown, self: string})[]} */
	const batched = [];
	for (let at = 0; at < items.length; at += BATCH) {
		const batch = items.slice(at, at + BATCH);
		const r = await readRepositoryBatch(
			repo,
			batch.map((i) => i.number),
		);
		for (const item of batch)
			batched.push(
				r.ok
					? { item, alias: r.out[`i${item.number}`], self: r.out.nameWithOwner }
					: { item, read: r },
			);
	}
	return mapLimit(batched, ISSUE_READ_CONCURRENCY, async (b) =>
		"read" in b
			? b
			: {
					item: b.item,
					read: await completeRead(repo, b, { want, strict }),
				},
	);
}

module.exports = { readLinksMany, readRestLinks, parseRestRow };
