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
	const of = (
		/** @type {import("./lib/chrome-child-census.js").ChildClass} */ c,
	) => census.children.filter((child) => child.class === c);
	const unexplained = of("unexplained");
	for (const child of unexplained) {
		const tabs = child.left.map(named).join("; ");
		const remedy = child.recorded
			? `Close with: node ${scriptPath("claude-child.js")} chrome-close --session ${child.sessionId}`
			: "No launcher record names it, so no closer can reach it: close it in Chrome by hand.";
		ctx.warn(
			"UNEXPLAINED-TAB",
			`session ${child.sessionId} on ${child.seat} left ${child.left.length} tab(s) open: ${tabs}. ${remedy}`,
			child,
			`UNEXPLAINED-TAB\t${child.sessionId}\t${child.seat}\t${tabs}`,
		);
	}
	const parents = of("parent");
	for (const child of parents) {
		const tabs = child.left.map(named).join("; ");
		ctx.warn(
			"PARENT-TAB",
			`session ${child.sessionId} on ${child.seat} left ${child.left.length} tab(s) open: ${tabs}. The launcher never started it: it drove Chrome itself, so no closer reaches it; close it in Chrome by hand.`,
			child,
			`PARENT-TAB\t${child.sessionId}\t${child.seat}\t${tabs}`,
		);
	}
	const hours = HOLD_MS / 3_600_000;
	ctx.say(
		`held: ${of("held").length} child(ren) holding a hand-over tab within its ${hours} h hold.`,
	);
	ctx.say(
		`given up: ${of("given-up").length} child(ren) whose tabs no closer could close.`,
	);
	const counted = census.children.length - of("running").length;
	if (ctx.findings.length === 0)
		return {
			okLine: `no Chrome child from ${since} to ${until} left a tab unexplained (${counted} counted, ${of("clean").length} clean).`,
		};
	return {
		noun: "Chrome session(s) with a tab left unexplained",
		count: unexplained.length + parents.length,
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
