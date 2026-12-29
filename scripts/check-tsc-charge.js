#!/usr/bin/env node

const { runCheck } = require("./lib/check");
const { caught } = require("./lib/caught.js");
const { hostRoot } = require("./lib/host-root.js");
const {
	WINDOW_DAYS,
	capKills,
	outgrown,
	readTscPeaks,
	tscPeakLogPath,
	windowRows,
} = require("./lib/tsc-charge.mts");

// guess, workflow-core#6090
const KILL_SHARE_MIN_RUNS = 59;
// guess, workflow-core#6090
const KILL_SHARE_WARN = 0.05;
// guess, workflow-core#7340
const OUTGROWN_SHARE_WARN = 0.01;
// guess, the fewest runs in which one overrun is not past 1%, workflow-core#7340
const OUTGROWN_MIN_RUNS = 100;

/** @param {number} share */
const pct = (share) => `${(share * 100).toFixed(1)}%`;

runCheck({
	name: "tsc-charge",
	usage: "node check-tsc-charge.js [--json]",
	run(ctx) {
		const file = tscPeakLogPath(hostRoot());
		if (file === null) return ctx.skip("no repository root to read.");
		let read;
		try {
			read = readTscPeaks(file);
		} catch (e) {
			return ctx.broken(`${file} would not read: ${caught(e).message}`);
		}
		if (read === null)
			return ctx.skip(
				`no \`tsc\` peak recorded at ${file}: \`queue-run.js --tsc\` records one only where a user systemd manager answers.`,
			);
		if (read.rows.length === 0)
			return ctx.broken(
				`${file} holds ${read.bad} line(s) and none reads as a \`tsc\` peak.`,
			);
		const now = Date.now();
		const window = windowRows(read.rows, now);
		const { cold, over } = outgrown(read.rows, now);
		const torn =
			read.bad > 0
				? `; ${read.bad} line(s) would not read and are not counted`
				: "";
		const overShare = cold === 0 ? 0 : over.length / cold;
		const kills = capKills(window);
		const killShare = kills.capped === 0 ? 0 : kills.killed / kills.capped;
		const days = `over the last ${WINDOW_DAYS} days`;
		const killLine = `the cap killed ${kills.killed} of ${kills.capped} warm run(s) (${pct(killShare)})`;
		const overLine = `${over.length} of ${cold} cold run(s) peaked above what the derivation charged from the runs before them (${pct(overShare)})`;
		const outgrowing =
			cold >= OUTGROWN_MIN_RUNS && overShare > OUTGROWN_SHARE_WARN;
		const killing =
			kills.capped >= KILL_SHARE_MIN_RUNS && killShare > KILL_SHARE_WARN;
		const data = { runs: window.length, cold, ...kills, over: over.length };
		if (!outgrowing && !killing) {
			const okLine = `the \`tsc\` charge holds ${days}: ${overLine}; ${killLine}${torn}`;
			return { okLine, data: { okLine, ...data } };
		}
		if (outgrowing) {
			const worst = over.reduce((a, r) => (r.peakMb > a.peakMb ? r : a));
			const line = `${overLine} ${days}, past ${pct(OUTGROWN_SHARE_WARN)} over at least ${OUTGROWN_MIN_RUNS}, the highest ${worst.peakMb} MB at ${worst.at} against ${worst.derivedMb} MB: the charge is the p99 of those cold peaks plus a margin, so widen \`MARGIN_MB\` in \`scripts/lib/peak-price.mts\`, in workflow-core itself, which prices browser checks too (workflow-core#8575); the p99 is \`PERCENTILE\` in \`scripts/lib/part-suite-peak.js\`, which prices part-suites too (workflow-core#7340)${torn}.`;
			ctx.warn("OUTGROWN", line);
			ctx.say(line);
		}
		if (killing) {
			const line = `${killLine} ${days}, past ${pct(KILL_SHARE_WARN)} over at least ${KILL_SHARE_MIN_RUNS}: each kill wastes the warm run and queues it again cold, so widen the cap's gap below the cold charge, \`TSC_WARM_GAP_MB\` in \`scripts/lib/tsc-charge.mts\`, in workflow-core itself (workflow-core#6090, workflow-core#7340)${torn}.`;
			ctx.warn("CAP-KILLS", line);
			ctx.say(line);
		}
		return { noun: "tsc charge finding(s)", data };
	},
});
