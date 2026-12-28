const { objectOrThrow } = require("./json-shape.mts");
const {
	QUEUE_HEADS,
	QUEUE_PREFIX,
	queueBranch,
	queueNameOf,
} = require("./landing-refs.js");
const { formatHoursMin, oldestWaiting } = require("./queue-gauge.js");
const { QUEUE_ALERT_TITLES, STALL_MS } = require("./queue-tickets.js");

// https://docs.github.com/en/rest/activity/events
const PUSH_PAGE = 100;
const QUEUE_BACKSTOP_MS = STALL_MS;
// "behind" is a sha main holds: https://docs.github.com/en/rest/commits/commits#compare-two-commits
const ON_MAIN = new Map([
	["behind", true],
	["identical", true],
	["ahead", false],
	["diverged", false],
]);

/**
 * @typedef {{timestamp: string, after: string}} Push
 * @typedef {(path: string) => Promise<unknown>} Get
 * @typedef {{stalled: boolean, line: string, title?: string,
 *   ticket?: string}} Verdict
 */

/** @param {unknown} p @returns {p is Push} */
const isPush = (p) =>
	typeof p === "object" &&
	p !== null &&
	"timestamp" in p &&
	typeof p.timestamp === "string" &&
	Number.isFinite(Date.parse(p.timestamp)) &&
	"after" in p &&
	typeof p.after === "string";

/**
 * @param {Get} get
 * @param {string} sha
 * @returns {Promise<boolean>}
 */
async function isOnMain(get, sha) {
	const { status } = objectOrThrow(
		await get(`/compare/main...${sha}?per_page=1`),
		`the comparison of ${sha} with main`,
		{ status: "string" },
	);
	const onMain = ON_MAIN.get(status);
	if (onMain === undefined)
		throw new Error(`${sha} compares with main as ${status}`);
	return onMain;
}

/**
 * @param {Get} get
 * @param {string} ref
 * @param {string} waitingSha
 * @returns {Promise<number|null>}
 */
async function readWaitStart(get, ref, waitingSha) {
	const feed = await get(
		`/activity?ref=${encodeURIComponent(ref)}&per_page=${PUSH_PAGE}`,
	);
	if (!Array.isArray(feed)) throw new Error(`no activity feed for ${ref}`);
	if (!feed.every(isPush))
		throw new Error(`a push to ${ref} with no timestamp or sha in the feed`);
	const deleted = feed.findIndex(
		(a) =>
			/** @type {{activity_type?: unknown}} */ (a).activity_type ===
			"branch_deletion",
	);
	let since = null;
	for (const push of deleted === -1 ? feed : feed.slice(0, deleted)) {
		if (push.after !== waitingSha && (await isOnMain(get, push.after))) break;
		since = Date.parse(push.timestamp);
	}
	return since;
}

/**
 * @param {Get} get
 * @param {number} now
 * @returns {Promise<Verdict[]>}
 */
async function judgeQueue(get, now) {
	const refs = await get(`/git/matching-refs/heads/${QUEUE_PREFIX}`);
	if (!Array.isArray(refs)) throw new Error("no list of queue refs");
	/** @type {import("./queue-gauge.js").Waiting[]} */
	const waiting = [];
	/** @type {Verdict[]} */
	const skipped = [];
	for (const r of refs) {
		const { ref, object } =
			/** @type {{ref?: unknown, object?: {sha?: unknown}}} */ (r);
		const sha = object?.sha;
		if (typeof ref !== "string" || typeof sha !== "string")
			throw new Error("a queue ref with no name or sha");
		const name = queueNameOf(ref);
		if (await isOnMain(get, sha)) {
			skipped.push({
				stalled: false,
				line: `${queueBranch(name)} is skipped: main already holds its commit.`,
			});
			continue;
		}
		const since = await readWaitStart(get, ref, sha);
		if (since === null)
			skipped.push({
				stalled: false,
				line: `${queueBranch(name)} is skipped: its activity feed lists no waiting push.`,
			});
		else waiting.push({ name, sha, since });
	}
	const oldest = oldestWaiting(waiting);
	if (oldest === null)
		return [...skipped, { stalled: false, line: "No queue ref waits." }];
	const waited = now - oldest.since;
	return [
		...skipped,
		{
			stalled: waited > QUEUE_BACKSTOP_MS,
			line: `${queueBranch(oldest.name)}, the oldest of ${waiting.length} queue refs, has waited since its first push not on main, at ${new Date(oldest.since).toISOString()}: ${formatHoursMin(waited)}, against ${formatHoursMin(QUEUE_BACKSTOP_MS)}.`,
			title: "Queue ref waiting",
			ticket: QUEUE_ALERT_TITLES.age,
		},
	];
}

/**
 * @param {{get: Get, now: number, say: (line: string) => void}} deps
 * @returns {Promise<number>}
 */
async function runAlarm({ get, now, say }) {
	/** @type {Verdict[]} */
	let verdicts;
	try {
		verdicts = await judgeQueue(get, now);
	} catch (e) {
		say(
			`::error title=Check broken, not a stall::Could not read the queue refs: ${e instanceof Error ? e.message : String(e)}. Whether it stalled is unknown: read git ls-remote origin '${QUEUE_HEADS}*', then this run's log.`,
		);
		return 2;
	}
	let stalled = false;
	for (const v of verdicts) {
		stalled ||= v.stalled;
		say(
			v.stalled
				? `::error title=${v.title}::${v.line} Look first at: the open "${v.ticket}" ticket, then wsl --list --running on Windows and memcheck in WSL, as the refill loop files that ticket only while the machine runs.`
				: v.line,
		);
	}
	return stalled ? 1 : 0;
}

module.exports = { runAlarm };
