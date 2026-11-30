#!/usr/bin/env node

const { runCheck } = require("./lib/check");
const { caught } = require("./lib/caught.js");
const { hostRoot } = require("./lib/host-root.js");
const { outgrown, readTscPeaks, tscPeakLogPath } = require("./lib/tsc-peak.js");

const CHARGE = "`TSC_PEAKS_MB` in `scripts/lib/launch-charge.js`";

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
		if (over.length === 0) {
			const top = Math.max(...read.rows.map((r) => r.peakMb));
			const okLine = `the \`tsc\` charge holds: the highest of ${read.rows.length} run(s), ${cold} cold, peaked at ${top} MB${torn}`;
			return { okLine, data: { okLine, runs: read.rows.length, cold } };
		}
		const worst = over.reduce((a, r) => (r.peakMb > a.peakMb ? r : a));
		const line = `${over.length} of ${read.rows.length} \`tsc\` run(s) peaked above their charge, the highest ${worst.peakMb} MB, ${worst.cold ? "cold" : "warm"}, at ${worst.at} against ${worst.nowMb} MB (${CHARGE}): re-measure a cold \`commands.typecheck\`, every \`*.tsbuildinfo\` deleted first, and raise the charge in workflow-core itself (workflow-core#5997)${torn}.`;
		ctx.warn("OUTGROWN", line);
		ctx.say(line);
		return {
			noun: "outgrown tsc charge(s)",
			data: { over: over.length, runs: read.rows.length, worst },
		};
	},
});
