const { ignoreFailure } = require("./caught.js");
const { entryAt } = require("./list-entry.mts");
const { now } = require("./clock.js");
const { sleepSync } = require("./sleep-sync.mts");
const { writeReport } = require("./notify-report.js");
const { reportOwner } = require("./session-id.js");
const {
	HOLD_MS,
	appendClosed,
	deleteRecord,
	giveUp,
	isLauncherLive,
	isSpent,
	listRecords,
	isProcessLive,
	readRecord,
	recordLock,
	reviveGivenUp,
	sweepSkip,
	tabStateOf,
	writeLastSweep,
	writeRecord,
} = require("./chrome-child-store.js");
const { named } = require("./chrome-child.js");
const { dropGroups, findOpenGroups } = require("./chrome-groups.mts");
const { seatProfile } = require("./chrome-profile.mts");
const { closeIdleChildWindows } = require("./chrome-windows.mts");
const { readOwnIdentity } = require("./arbiter-proc.js");
const { writeFd } = require("./write-fd.js");

// guess, workflow-core#5529
const CHILD_WAIT_MS = 5000;
// guess, workflow-core#5529
const POLL_MS = 100;
const KILLED_WAIT_MS = 1000;

/** @param {string | undefined} outcome */
const isSettled = (outcome) => outcome === "closed" || outcome === "gone";

/** @param {string} outcome */
const isShut = (outcome) => outcome === "no-window" || outcome === "no-bar";

/**
 * @typedef {import("./chrome-child-store.js").ChildRecord} ChildRecord
 * @typedef {import("./chrome-child-store.js").ClosedBy} ClosedBy
 * @typedef {import("./chrome-groups.mts").Dropped} Dropped
 * @typedef {{sessionId: string, reason?: string,
 *   outcome: Dropped["outcome"] | "given-up" | "locked"}} Closed
 */

/**
 * @param {number | null} pid
 * @param {string | null} start
 * @param {number} ms
 */
function waitGone(pid, start, ms) {
	const deadline = Date.now() + ms;
	while (isProcessLive(pid, start)) {
		if (Date.now() > deadline) return false;
		sleepSync(POLL_MS);
	}
	return true;
}

/** @param {ChildRecord} record */
function endChild({ childPid, childStart }) {
	if (waitGone(childPid, childStart, CHILD_WAIT_MS) || !childPid) return;
	for (const target of [-childPid, childPid])
		ignoreFailure(() => process.kill(target, "SIGKILL"));
	waitGone(childPid, childStart, KILLED_WAIT_MS);
}

/** @param {import("./chrome-child-store.js").GivenUpRecord} gone */
function reportGivenUp(gone) {
	const tabs = gone.heldTab ? [gone.heldTab] : (gone.tabs ?? []);
	const pages = tabs.length > 0 ? tabs : (gone.seen ?? []);
	const listed =
		pages.length > 0
			? pages.map(named).join(", ")
			: "pages the record does not name";
	writeReport(`chrome-give-up-${gone.sessionId}`, {
		outcome: "WARN",
		text: `A Chrome child's tab group could not be deleted and was given up (${gone.reason}): ${listed}, seat ${gone.seat}, session ${gone.sessionId}. Tell the founder to delete it in Chrome by hand: right-click the group named Claude, then "Delete group".`,
		owner: reportOwner(process.env),
	});
}

/** @param {{profile?: string | null, session?: string | null, self?: string}} [ended] */
function closeIdleWindows(ended) {
	const { notes } = closeIdleChildWindows(ended);
	for (const line of notes) writeFd(2, `chrome-close: ${line}\n`);
}

/** @param {ChildRecord} record */
function buildOwner(record) {
	const {
		sessionId,
		session = null,
		profile = null,
		tabs = [],
		heldTab,
		seen = [],
		groups = [],
	} = record;
	return {
		sessionId,
		session,
		profile,
		tabs: heldTab ? [...tabs, heldTab] : tabs,
		seen,
		groups,
		tabState: tabStateOf(record),
	};
}

/** @param {string} sessionId */
function readOpenGroups(sessionId) {
	const record = readRecord(sessionId);
	return record ? findOpenGroups(buildOwner(record)) : [];
}

/**
 * @param {ChildRecord} record
 * @param {Date} at
 * @returns {ChildRecord}
 */
function shutTabs({ heldTab, heldSince, tabs = [], ...rest }, at) {
	const held = heldTab && tabs.length === 0 ? [heldTab] : tabs;
	return { ...rest, tabs: held, tabsShut: true, shutAt: at.toISOString() };
}

/**
 * @param {ChildRecord} record
 * @param {Dropped} dropped
 * @param {ClosedBy} by
 * @param {Date} at
 * @returns {ChildRecord}
 */
function buildRetry(record, { outcome, reason }, by, at) {
	const next = isShut(outcome) ? shutTabs(record, at) : record;
	if (outcome === "no-window" || by === "launcher")
		return { ...next, lastReason: reason };
	return {
		...next,
		attempts: next.attempts + (outcome === "unread" ? 0 : 1),
		lastAttemptAt: at.toISOString(),
		lastReason: outcome === "unread" ? outcome : reason,
	};
}

/**
 * @param {ChildRecord} record
 * @param {Dropped} dropped
 * @param {ClosedBy} by
 * @returns {Closed}
 */
function settle(record, dropped, by) {
	const { sessionId, heldSince } = record;
	const { outcome, reason } = dropped;
	const at = new Date(now());
	if (isSettled(outcome)) {
		deleteRecord(sessionId);
		appendClosed({
			sessionId,
			...(heldSince && outcome === "closed" ? { heldSince } : {}),
			closedAt: at.toISOString(),
			by,
		});
		return { sessionId, outcome };
	}
	const next = buildRetry(record, dropped, by, at);
	if (isSpent(next, now())) {
		reportGivenUp(giveUp(next, reason, at));
		return { sessionId, outcome: "given-up", reason };
	}
	writeRecord(next);
	return { sessionId, outcome, reason };
}

/**
 * @param {ChildRecord[]} records
 * @param {ClosedBy} by
 * @returns {Closed[]}
 */
function closeRecords(records, by) {
	/** @type {Closed[]} */
	const ended = [];
	/** @type {ChildRecord[]} */
	const mine = [];
	const locks = [];
	try {
		for (const { sessionId } of records) {
			const lock = recordLock(sessionId);
			if (!lock.acquire()) {
				ended.push({ sessionId, outcome: "locked" });
				continue;
			}
			locks.push(lock);
			const fresh = readRecord(sessionId);
			if (fresh)
				mine.push({
					...fresh,
					profile: fresh.profile ?? seatProfile(fresh.seat),
				});
			else ended.push({ sessionId, outcome: "gone" });
		}
		mine.forEach(endChild);
		const drops = dropGroups(mine.map(buildOwner));
		for (const [i, record] of mine.entries())
			ended.push(settle(record, entryAt(drops, i, "a record's close"), by));
		return ended;
	} finally {
		for (const lock of locks) lock.release();
	}
}

/** @param {ChildRecord} record */
const sweepSkipOf = (record) =>
	sweepSkip(record, now(), {
		launcherLive: isLauncherLive(record),
		locked: recordLock(record.sessionId).holder() !== null,
	});

/** @param {string} sessionId @returns {Closed} */
function closeEnded(sessionId) {
	const own = readRecord(sessionId);
	if (!own) return { sessionId, outcome: "gone" };
	const waiting = listRecords().filter(
		(r) =>
			r.sessionId !== sessionId &&
			r.profile === own.profile &&
			sweepSkipOf(r) === null,
	);
	const ended = closeRecords([own, ...waiting], "launcher");
	const mine = ended.find((e) => e.sessionId === sessionId);
	if (!mine) throw new Error(`the close of ${sessionId} has no outcome`);
	return mine;
}

/**
 * @param {{sessionId: string, seat: string, profile: string | null}} session
 * @param {{left: import("./chrome-child-store.js").HeldTab[],
 *   seen: import("./chrome-child.js").Page[]}} pages
 */
function closeOwn({ sessionId, seat, profile }, { left, seen }) {
	const me = readOwnIdentity();
	/** @type {ChildRecord} */
	const record = {
		sessionId,
		seat,
		profile,
		session: sessionId,
		launcherPid: me.pid,
		launcherStart: me.procStart,
		childPid: null,
		childStart: null,
		startedAt: new Date(now()).toISOString(),
		attempts: 0,
		tabs: left,
		seen,
	};
	writeRecord(record);
	const done = entryAt(closeRecords([record], "done"), 0, "own close");
	closeIdleWindows({ profile, session: sessionId, self: sessionId });
	const { outcome } = done;
	return {
		line: { ...done },
		exit: isSettled(outcome) || isShut(outcome) ? 0 : 1,
	};
}

/**
 * @param {string} sessionId
 * @param {{trap: boolean}} opts
 * @returns {{line: Record<string, unknown>, exit: number}}
 */
function closeSession(sessionId, { trap }) {
	const record = readRecord(sessionId) ?? reviveGivenUp(sessionId);
	if (!record)
		return {
			line: { sessionId, outcome: "no-record" },
			exit: 0,
		};
	const launcherGone = trap
		? waitGone(record.launcherPid, record.launcherStart, CHILD_WAIT_MS)
		: !isLauncherLive(record);
	if (!launcherGone)
		return {
			line: {
				sessionId,
				outcome: "refused",
				reason: "its launcher still runs; it closes its own tabs",
			},
			exit: 1,
		};
	const [done] = closeRecords([record], trap ? "trap" : "done");
	const { profile, session } = record;
	closeIdleWindows({ profile, session, self: sessionId });
	return { line: { ...done }, exit: isSettled(done?.outcome) ? 0 : 1 };
}

function sweep() {
	writeLastSweep(new Date(now()));
	const due = [];
	const skipped = [];
	for (const record of listRecords()) {
		const why = sweepSkipOf(record);
		if (why) skipped.push({ sessionId: record.sessionId, why });
		else due.push(record);
	}
	const swept = closeRecords(due, "sweep");
	closeIdleWindows();
	return { line: { swept, skipped }, exit: 0 };
}

function listHeld() {
	const held = listRecords()
		.filter((r) => r.heldSince)
		.map((r) => ({
			sessionId: r.sessionId,
			seat: r.seat,
			heldSince: r.heldSince,
			holdEndsAt: new Date(
				Date.parse(r.heldSince ?? "") + HOLD_MS,
			).toISOString(),
			title: r.heldTab?.title ?? null,
			url: r.heldTab?.url ?? null,
		}));
	return { line: { held }, exit: 0 };
}

module.exports = {
	closeEnded,
	closeOwn,
	closeSession,
	isSettled,
	isShut,
	listHeld,
	readOpenGroups,
	sweep,
};
