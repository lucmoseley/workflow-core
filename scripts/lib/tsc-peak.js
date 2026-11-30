const fs = require("node:fs");
const path = require("node:path");
const { chargeMb } = require("./launch-charge.js");
const { readJsonl } = require("./jsonl.js");
const { markersDir } = require("./marker-root.js");
const { DAY_MS, appendRetained } = require("./retained-jsonl.js");
const { systemdRun } = require("./systemd-bins.js");
const { repoRoot } = require("./test-pass-marker.js");

const TSC_PEAK_LOG = ".tsc-peaks.jsonl";
// guess, workflow-core#6022
const TSC_PEAK_RETAIN_MS = 30 * DAY_MS;
const PEAK_FD = 3;

// workflow-core#6022
const PEAK_SCRIPT = `"$@" ${PEAK_FD}>&- <&0 & c=$!
for g in TERM HUP; do trap "kill -s $g $c 2>/dev/null" $g; done
trap "kill -s TERM $c 2>/dev/null" INT
s=0
while kill -0 $c 2>/dev/null; do wait $c; s=$?; done
IFS= read -r cg < /proc/self/cgroup
cat "/sys/fs/cgroup\${cg#0::}/memory.peak" >&${PEAK_FD} 2>/dev/null
exit $s`;

/**
 * @typedef {{ at: string, session: string|null, peakMb: number, cold: boolean,
 *   major: number|null, chargeMb: number, code: number, wallS: number,
 *   command: string }} TscPeak
 */

/**
 * @param {string} [root]
 * @returns {string|null}
 */
function tscPeakLogPath(root) {
	const canonical = repoRoot(root);
	return canonical ? path.join(markersDir(canonical), TSC_PEAK_LOG) : null;
}

/**
 * @param {readonly string[]} words
 * @returns {string[]}
 */
const buildMeasuredArgv = (words) => [
	systemdRun(),
	"--user",
	"--scope",
	"--quiet",
	"--collect",
	"-p",
	"MemoryAccounting=yes",
	"--",
	"sh",
	"-c",
	PEAK_SCRIPT,
	"sh",
	...words,
];

/**
 * @param {string} dir
 * @returns {boolean}
 */
function isCold(dir) {
	try {
		return !fs.readdirSync(dir).some((f) => f.endsWith(".tsbuildinfo"));
	} catch {
		return false;
	}
}

/**
 * @param {string} text
 * @returns {number|null}
 */
function peakMbOf(text) {
	const bytes = Number(text.trim());
	return text.trim() !== "" && Number.isSafeInteger(bytes) && bytes > 0
		? Math.round(bytes / 1_048_576)
		: null;
}

/**
 * @param {string|null} file
 * @param {TscPeak} row
 * @returns {boolean}
 */
const recordTscPeak = (file, row) =>
	appendRetained(file, row, TSC_PEAK_RETAIN_MS);

/**
 * @param {string} file
 * @returns {{ rows: TscPeak[], bad: number } | null}
 */
function readTscPeaks(file) {
	const read = readJsonl(file);
	if (read === null) return null;
	const rows = /** @type {TscPeak[]} */ (
		read.rows.filter(
			(r) => typeof r.peakMb === "number" && typeof r.cold === "boolean",
		)
	);
	return { rows, bad: read.bad.length + read.rows.length - rows.length };
}

/**
 * @param {readonly TscPeak[]} rows
 * @param {(major: number|null) => number} [charge]
 * @returns {(TscPeak & { nowMb: number })[]}
 */
const outgrown = (rows, charge = (major) => chargeMb({ kind: "tsc", major })) =>
	rows
		.map((r) => ({ ...r, nowMb: charge(r.major) }))
		.filter((r) => r.peakMb > r.nowMb);

module.exports = {
	PEAK_FD,
	isCold,
	buildMeasuredArgv,
	outgrown,
	peakMbOf,
	readTscPeaks,
	recordTscPeak,
	tscPeakLogPath,
};
