const path = require("node:path");
const { chargeMb, warmTscMb } = require("./launch-charge.js");
const { readJsonl } = require("./jsonl.js");
const { SCRATCH_DIR, isScratch } = require("./scratch-dir.js");
const { unwrapArgv } = require("./shell-parse.js");
const { markersDir } = require("./marker-root.js");
const { DAY_MS, appendRetained } = require("./retained-jsonl.js");
const { systemdRun } = require("./systemd-bins.js");
const { repoRoot } = require("./test-pass-marker.js");
const { tscLaunchBin } = require("./tsc-slot.js");

const TSC_PEAK_LOG = ".tsc-peaks.jsonl";
// guess, #6022
const TSC_PEAK_RETAIN_MS = 30 * DAY_MS;
const PEAK_FD = 3;

// #6022 #6510
const PEAK_SCRIPT = `pid= ready= pending=
forward() { if [ -n "$pid" ] && [ -n "$ready" ] && [ -n "$pending" ]; then kill -s $pending $pid 2>/dev/null; pending=; fi; }
trap 'pending=TERM; forward' TERM; trap 'pending=HUP; forward' HUP; trap 'pending=TERM; forward' INT; trap 'ready=1; forward' USR1
{ kill -s USR1 $$; exec "$@"; } ${PEAK_FD}>&- <&0 & pid=$!
forward
while kill -0 $pid 2>/dev/null; do wait $pid; done
wait $pid; s=$?
IFS= read -r cg < /proc/self/cgroup
d="/sys/fs/cgroup\${cg#0::}"
cat "$d/memory.peak" >&${PEAK_FD} 2>/dev/null
grep '^oom_kill ' "$d/memory.events" >&${PEAK_FD} 2>/dev/null
exit $s`;

/**
 * @typedef {{ at: string, session: string|null, peakMb: number, cold: boolean,
 *   major: number|null, chargeMb: number, capMb?: number|null,
 *   capKilled?: boolean, code: number, wallS: number, command: string }} TscPeak
 */

const SCRATCH_ROOT = SCRATCH_DIR.slice(0, -1);

/** @param {string} target */
function inScratch(target) {
	const p = path.posix.normalize(target);
	return path.posix.isAbsolute(p)
		? p.includes(`/${SCRATCH_DIR}`) || p.endsWith(`/${SCRATCH_ROOT}`)
		: p === SCRATCH_ROOT || isScratch(p);
}

/** @param {string[]} words @returns {string | null} */
function operandOf(words) {
	if (tscLaunchBin(words) !== null) {
		let named = ".";
		for (const [i, word] of words.entries()) {
			if (word.startsWith("--project=")) named = word.slice(10);
			else if (word === "-p" || word === "--project")
				named = words[i + 1] ?? named;
		}
		return named;
	}
	if (path.basename(words[0] ?? "") !== "node") return null;
	return words.slice(1).find((w) => !w.startsWith("-")) ?? null;
}

/**
 * @param {readonly string[]} words
 * @returns {boolean}
 */
const hasScratchOperand = (words) =>
	unwrapArgv([...words]).some((run) => {
		const operand = operandOf(run.words);
		return (
			operand !== null &&
			inScratch(path.posix.join(...run.chdirs.map((c) => c.dir), operand))
		);
	});

/**
 * @param {string} root
 * @returns {string|null}
 */
function tscPeakLogPath(root) {
	const canonical = repoRoot(root);
	return canonical ? path.join(markersDir(canonical), TSC_PEAK_LOG) : null;
}

/**
 * #6090
 * @param {number} capMb
 */
const buildCapProps = (capMb) => [
	"-p",
	`MemoryMax=${capMb}M`,
	"-p",
	"MemorySwapMax=0",
	"-p",
	"OOMPolicy=continue",
];

/**
 * @param {readonly string[]} words
 * @param {number | null} [capMb]
 * @returns {string[]}
 */
const buildMeasuredArgv = (words, capMb = null) => [
	systemdRun(),
	"--user",
	"--scope",
	"--quiet",
	"--collect",
	"-p",
	"MemoryAccounting=yes",
	...(capMb === null ? [] : buildCapProps(capMb)),
	"--",
	"sh",
	"-c",
	PEAK_SCRIPT,
	"sh",
	...words,
];

/**
 * @param {string} text
 * @returns {number|null}
 */
function peakMbOf(text) {
	const first = (text.split("\n")[0] ?? "").trim();
	const bytes = Number(first);
	return first !== "" && Number.isSafeInteger(bytes) && bytes > 0
		? Math.round(bytes / 1_048_576)
		: null;
}

const OOM_KILL_LINE = /^oom_kill (\d+)$/m;

/**
 * @param {string} text
 * @returns {number}
 */
function oomKillsOf(text) {
	const m = OOM_KILL_LINE.exec(text);
	return m === null ? 0 : Number(m[1]);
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
 * @param {(row: TscPeak) => number} [charge]
 * @returns {(TscPeak & { nowMb: number })[]}
 */
const outgrown = (
	rows,
	charge = (r) =>
		chargeMb({
			kind: "tsc",
			major: r.major,
			warm: typeof r.capMb === "number",
		}),
) =>
	rows
		.filter((r) => r.capKilled !== true)
		.map((r) => ({ ...r, nowMb: charge(r) }))
		.filter((r) => r.peakMb > r.nowMb);

/** @param {readonly TscPeak[]} rows */
function capKills(rows) {
	const capped = rows.filter(
		(r) => typeof r.capMb === "number" && r.capMb === warmTscMb(r.major),
	);
	return {
		capped: capped.length,
		killed: capped.filter((r) => r.capKilled === true).length,
	};
}

module.exports = {
	PEAK_FD,
	buildMeasuredArgv,
	capKills,
	hasScratchOperand,
	oomKillsOf,
	outgrown,
	peakMbOf,
	readTscPeaks,
	recordTscPeak,
	tscPeakLogPath,
};
