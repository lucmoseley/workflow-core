import os from "node:os";
import path from "node:path";
import { orFallback } from "./caught.js";
import { now as clockNow } from "./clock.js";
import { readLoad1 } from "./cpu-sample.js";
import { repoRoot } from "./git.js";
import { readJsonl } from "./jsonl.js";
import { MARKERS_REL } from "./marker-root.js";
import { BUCKETS, WINDOW_MS } from "./part-suite-peak.js";
import { RUN_LEDGER } from "./run-ledger.js";
import { ceilingMs } from "./suite-ceiling.js";

// guess: under 1/1.46, the median load1 rise measured from start to end of 11 touched runs, #7864
const BUDGET_SHARE = 0.6;
// guess, #7864
const MIN_SAMPLES = 10;
// guess: below part-suite-peak.js's 21-120 bucket a run's fixed start-up swamps its time a file, #7864
const MIN_FILES = (BUCKETS.find((b) => b.label === "5-20")?.max ?? 20) + 1;
// guess, #7864
const PERCENTILE = 0.9;

interface LedgerLine {
	kind?: unknown;
	suite?: unknown;
	verdict?: unknown;
	resolvedFiles?: unknown;
	durationMs?: unknown;
	load1AtStart?: unknown;
	startedAt?: unknown;
	at?: unknown;
}

export interface TimeBound {
	files: number;
	secondsPerFile: number;
	samples: number;
	load1: number;
	cores: number;
	budgetS: number;
	ceilingS: number;
}

// guess: time a file scales linearly with load1 a core past 1, #7864
const contention = (load1: number, cores: number) => Math.max(1, load1 / cores);

const isCount = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n) && n >= 0;

function secondsPerFileUnloaded(
	line: LedgerLine,
	at: { suite: string; since: number; now: number; cores: number },
): number | null {
	if (line.kind !== "touched" || line.suite !== at.suite) return null;
	if (line.verdict === "stalled") return null;
	const { resolvedFiles: files, durationMs: ms, load1AtStart: load1 } = line;
	if (!isCount(files) || files < MIN_FILES) return null;
	if (!isCount(ms) || ms === 0 || !isCount(load1)) return null;
	const started = Date.parse(String(line.startedAt ?? line.at));
	if (!(started >= at.since && started <= at.now)) return null;
	if (line.verdict === "killed") return Number.POSITIVE_INFINITY;
	return ms / 1000 / files / contention(load1, at.cores);
}

function timeBoundOf(
	lines: readonly LedgerLine[],
	run: {
		suite: string;
		now: number;
		cores: number;
		load1: number;
		ceiling: number;
	},
): TimeBound | null {
	const { suite, now, cores, load1, ceiling } = run;
	if (!(cores > 0) || !isCount(load1)) return null;
	const at = { suite, since: now - WINDOW_MS, now, cores };
	const rates = lines
		.map((line) => secondsPerFileUnloaded(line, at))
		.filter((r) => r !== null)
		.sort((a, b) => a - b);
	if (rates.length < MIN_SAMPLES) return null;
	const rate = rates[Math.ceil(PERCENTILE * rates.length) - 1] as number;
	const secondsPerFile = rate * contention(load1, cores);
	const ceilingS = ceiling / 1000;
	const budgetS = ceilingS * BUDGET_SHARE;
	return {
		files: Math.max(1, Math.floor(budgetS / secondsPerFile)),
		secondsPerFile,
		samples: rates.length,
		load1,
		cores,
		budgetS,
		ceilingS,
	};
}

export function readTouchedTimeBound(
	at: string,
	suite: string,
	{
		file,
		now = clockNow(),
		cores = os.cpus()?.length || 0,
		load1 = readLoad1,
		ceiling = ceilingMs(),
	}: {
		file?: string;
		now?: number;
		cores?: number;
		load1?: () => number | null;
		ceiling?: number;
	} = {},
): TimeBound | null {
	const root = file ? null : repoRoot(at);
	const ledger =
		file ?? (root ? path.join(root, MARKERS_REL, RUN_LEDGER) : null);
	const load = load1();
	if (ledger === null || load === null) return null;
	const rows = orFallback(
		() =>
			readJsonl(
				ledger,
				(raw: string) =>
					raw.includes('"kind":"touched"') && raw.includes("load1AtStart"),
			)?.rows ?? null,
		null,
	);
	if (!rows) return null;
	return timeBoundOf(rows as LedgerLine[], {
		suite,
		now,
		cores,
		load1: load,
		ceiling,
	});
}
