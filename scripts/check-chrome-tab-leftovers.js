#!/usr/bin/env node

const { runCheck } = require("./lib/check.js");
const { now } = require("./lib/clock.js");
const { parseWindow } = require("./lib/window-arg.mts");
const { scriptPath } = require("./lib/script-path.js");
const { readCensus, readTurnarounds } = require("./lib/chrome-child-census.js");
const { named } = require("./lib/chrome-child.js");
const { HOLD_MS, readFirstLaunch } = require("./lib/chrome-child-store.js");

/** @typedef {import("./lib/check.js").Ctx} Ctx */

/** @param {Ctx} ctx */
function turnaround(ctx) {
	const lines = readTurnarounds();
	for (const t of lines)
		ctx.say(
			`${t.sessionId}\t${t.heldSince}\t${t.closedAt}\t${t.minutes} min\t${t.by}`,
		);
	return {
		okLine: `${lines.length} held tab(s) closed, read from the closed log.`,
	};
}

/**
 * @param {Ctx} ctx
 * @returns {{since: number|null, until: number}}
 */
function readWindow(ctx) {
	if (ctx.has("--all")) {
		if (ctx.has("--since"))
			ctx.usageError("--since and --all contradict each other; pass one");
		return { since: null, until: now() };
	}
	const w = parseWindow({
		since: ctx.value("--since"),
		now: now(),
		defaultSince: "30d",
	});
	if (typeof w === "string") ctx.usageError(w);
	return w;
}

/** @typedef {import("./lib/chrome-child-census.js").ChildClass} ChildClass */

/** @type {[ChildClass, string][]} */
const LEFT_OPEN = [
	["given-up", "GIVEN-UP-TAB"],
	["unexplained", "UNEXPLAINED-TAB"],
	["parent", "PARENT-TAB"],
];

/** @param {import("./lib/chrome-child-census.js").Child} session */
function remedyFor(session) {
	const close = `node ${scriptPath("claude-child.js")} chrome-close --session ${session.sessionId}`;
	if (session.class === "parent")
		return "The launcher never started it: it drove Chrome itself, so no closer reaches it; close it in Chrome by hand.";
	if (session.class === "given-up")
		return `Every close of its tab group failed. Try again with: ${close}. Where that fails too, right-click the group named Claude in Chrome, pick "Delete group", then run the command once more to clear this.`;
	if (session.recorded) return `Close with: ${close}`;
	return "No launcher record names it, so no closer can reach it: close it in Chrome by hand.";
}

/** @param {Ctx} ctx */
async function run(ctx) {
	if (ctx.has("--turnaround")) {
		if (ctx.has("--since") || ctx.has("--all"))
			ctx.usageError(
				"--turnaround reads every held tab; drop --since and --all",
			);
		return turnaround(ctx);
	}
	const window = readWindow(ctx);
	const firstLaunch = readFirstLaunch();
	if (firstLaunch === null)
		ctx.skip("no Chrome child has run under the recording launcher yet.");
	const fromMs = Math.max(window.since ?? firstLaunch, firstLaunch);
	const since = new Date(fromMs).toISOString();
	const until = new Date(window.until).toISOString();
	ctx.say(`window: from ${since} to ${until}, half-open.`);
	const census = await readCensus(fromMs);
	if (census.listed === 0)
		ctx.skip(
			`no seat's projects/ could be read (${[...census.unreadable, ...census.absent].join("; ")}).`,
		);
	for (const dir of census.unreadable)
		ctx.warn(
			"CENSUS-UNREAD",
			`${dir} could not be read, so its Chrome children went uncounted.`,
			{ dir },
			`CENSUS-UNREAD\t${dir}`,
		);
	const of = (/** @type {ChildClass} */ c) =>
		census.children.filter((child) => child.class === c);
	const leftOpen = LEFT_OPEN.flatMap(([c, code]) =>
		of(c).map((session) => ({ session, code })),
	);
	for (const { session, code } of leftOpen) {
		const tabs = session.left.map(named).join("; ") || "no page named";
		ctx.warn(
			code,
			`session ${session.sessionId} on ${session.seat} left ${session.left.length} tab(s) open: ${tabs}. ${remedyFor(session)}`,
			session,
			`${code}\t${session.sessionId}\t${session.seat}\t${tabs}`,
		);
	}
	const hours = HOLD_MS / 3_600_000;
	ctx.say(
		`held: ${of("held").length} child(ren) holding a hand-over tab within its ${hours} h hold.`,
	);
	ctx.say(
		`shut: ${of("shut").length} child(ren) whose tabs are closed but whose saved group is still to delete; the session-start sweep retries each.`,
	);
	const counted = census.children.length - of("running").length;
	if (ctx.findings.length === 0)
		return {
			okLine: `no Chrome session from ${since} to ${until} left a tab open unexplained (${counted} counted, ${of("clean").length} clean).`,
		};
	return {
		noun: "Chrome session(s) with a tab left open",
		count: leftOpen.length,
		data: { since, until, counted },
	};
}

const SPEC = {
	name: "chrome-tab-leftovers",
	usage:
		"node check-chrome-tab-leftovers.js [--since <time|date|Nd> | --all | --turnaround] [--json] [--warn]",
	valueFlags: ["--since"],
	flags: ["--turnaround", "--all"],
	run,
};

const main = () => runCheck(SPEC);

module.exports = { main };
if (require.main === module) main();
