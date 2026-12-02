#!/usr/bin/env node

const { runCheck } = require("./lib/check");
const { caught } = require("./lib/caught.js");
const { hostRoot } = require("./lib/host-root.js");
const {
	capKills,
	outgrown,
	readTscPeaks,
	tscPeakLogPath,
} = require("./lib/tsc-peak.js");

const CHARGE =
	"`TSC_PEAKS_MB` or `TSC_WARM_PEAKS_MB` in `scripts/lib/launch-charge.js`";
// guess, workflow-core#6090
const KILL_SHARE_MIN_RUNS = 59;
// guess, workflow-core#6090
const KILL_SHARE_WARN = 0.05;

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
		const cold = read.rows.filter((r) => r.cold).length;
		const torn =
			read.bad > 0
				? `; ${read.bad} line(s) would not read and are not counted`
				: "";
		const over = outgrown(read.rows);
		const kills = capKills(read.rows);
		const share = kills.capped === 0 ? 0 : kills.killed / kills.capped;
		const killLine = `the cap killed ${kills.killed} of ${kills.capped} capped warm run(s) (${(share * 100).toFixed(1)}%)`;
		const killing =
			kills.capped >= KILL_SHARE_MIN_RUNS && share > KILL_SHARE_WARN;
		const data = { runs: read.rows.length, cold, ...kills };
		if (over.length === 0 && !killing) {
			const top = Math.max(...read.rows.map((r) => r.peakMb));
			const okLine = `the \`tsc\` charge holds: the highest of ${read.rows.length} run(s), ${cold} cold, peaked at ${top} MB; ${killLine}${torn}`;
			return { okLine, data: { okLine, ...data } };
		}
		if (over.length > 0) {
			const worst = over.reduce((a, r) => (r.peakMb > a.peakMb ? r : a));
			const line = `${over.length} of ${read.rows.length} \`tsc\` run(s) peaked above their charge, the highest ${worst.peakMb} MB, ${worst.cold ? "cold" : "warm"}, at ${worst.at} against ${worst.nowMb} MB (${CHARGE}): re-measure a cold \`commands.typecheck\`, every \`*.tsbuildinfo\` deleted first, and raise the charge in workflow-core itself (workflow-core#5997)${torn}.`;
			ctx.warn("OUTGROWN", line);
			ctx.say(line);
		}
		if (killing) {
			const line = `${killLine}, past ${KILL_SHARE_WARN * 100}% over at least ${KILL_SHARE_MIN_RUNS}: each kill wastes the warm run and queues it again cold, so re-measure the warm peak and raise the warm charge in workflow-core itself (${CHARGE}, workflow-core#6090)${torn}.`;
			ctx.warn("CAP-KILLS", line);
			ctx.say(line);
		}
		return {
			noun: "tsc charge finding(s)",
			data: { ...data, over: over.length },
		};
	},
});
