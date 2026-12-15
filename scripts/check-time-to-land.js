#!/usr/bin/env node

const { now, runCheck } = require("./lib/check");
const { landerLog } = require("./lib/lander-start.js");
const { queueLogFile, readQueueRows } = require("./lib/queue-log.js");
const { scriptPath } = require("./lib/script-path.js");
const { repoRoot } = require("./lib/git.js");
const {
	BASELINE_DAYS,
	TARGET_MULTIPLE,
	greenSuiteSpans,
	memberStays,
	parseLanderLog,
	partialWindowLines,
	readLogSince,
	judgeTimeToLand,
	secs,
} = require("./lib/time-to-land.js");
const { parseWindow } = require("./lib/window-arg.mts");

runCheck({
	name: "time-to-land",
	usage:
		"node check-time-to-land.js [--since <time|date|Nd>] [--until <time|date|Nd>] [--notify] [--json]",
	valueFlags: ["--since", "--until"],
	run(ctx) {
		const root = repoRoot() ?? ctx.skip("not in a git checkout.");
		const since = ctx.value("--since");
		const until = ctx.value("--until");
		const w = parseWindow({
			since,
			until,
			now: now(),
			defaultSince: `${BASELINE_DAYS}d`,
		});
		if (typeof w === "string") return ctx.usageError(w);
		const label =
			since == null && until == null ? `in ${BASELINE_DAYS} days` : w.label;
		const rows = readQueueRows(queueLogFile(root));
		const events = parseLanderLog(readLogSince(landerLog(root), w.since));
		const partial = partialWindowLines(w.since, [
			{ log: ".queue-log.jsonl", oldest: rows[0]?.at },
			{ log: ".lander.log", oldest: events[0]?.t },
		]);
		for (const line of partial) ctx.say(`${line}\n`);
		const r = judgeTimeToLand(memberStays(rows), greenSuiteSpans(events), w);
		const reading = `take-to-land p90 ${secs(r.p90Ms)} s, p50 ${secs(r.p50Ms)} s, over ${r.stays} queue ref(s) taken and landed or dropped ${label}; target ${secs(r.targetMs)} s, ${TARGET_MULTIPLE} times the green suite's p50 of ${secs(r.greenP50Ms)} s over ${r.greens} run(s); ${r.overTarget ?? "-"} of ${r.stays} over the target, ${r.overNeeded} calling it over`;
		if (r.over) {
			ctx.warn("SLOW-LANDING", reading);
			ctx.say(`SLOW-LANDING — ${reading}\n`);
			ctx.say(
				`  Where the time goes, step by step: node ${scriptPath("time-to-land.js")}\n`,
			);
		}
		return {
			okLine: r.judged
				? `${reading}.`
				: `time-to-land unjudged: no green run ${label} to set a target; ${r.stays} queue ref(s) taken and landed or dropped.`,
			noun: "landing queue over its time-to-land target",
			count: r.over ? 1 : 0,
			data: { ...r, partial },
		};
	},
});
