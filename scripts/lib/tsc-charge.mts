import fs from "node:fs";
import path from "node:path";
import { readJsonl } from "./jsonl.js";
import { markersDir } from "./marker-root.js";
import { MIN_SAMPLES, p99Of, WINDOW_MS } from "./part-suite-peak.js";
import { repoRoot } from "./test-pass-marker.js";

const TSC_PEAK_LOG = ".tsc-peaks.jsonl";

// measured 2,045 MB (TypeScript 5) and 2,034 MB (7, the highest of 1,122 cold runs in .tsc-peaks.jsonl, rounded up) cgroup memory.peak, #4849 #6353 #6377
const TSC_PEAKS_MB = new Map([
	[5, 2045],
	[7, 2050],
]);
// measured 0.18% of 2,274 cold TypeScript 7 runs over the 7-day p99 plus 50 MB, against 1.0% at 25 MB and 3.9% at 0, #7296
const TSC_MARGIN_MB = 50;
// measured #6377's 2,050 MB cold charge against its 1,750 MB warm cap
const TSC_WARM_GAP_MB = 300;
// #6080 #6090
const TSC_WARM_MAJORS = new Set([7]);

export const WINDOW_DAYS = WINDOW_MS / (24 * 60 * 60 * 1000);

export interface TscPeak {
	at: string;
	session: string | null;
	peakMb: number;
	cold: boolean;
	major: number | null;
	chargeMb: number;
	capMb?: number | null;
	capKilled?: boolean;
	code: number;
	wallS: number;
	command: string;
}

const logPaths = new Map<string, string | null>();

export function tscPeakLogPath(root: string): string | null {
	const known = logPaths.get(root);
	if (known !== undefined) return known;
	const canonical = repoRoot(root);
	const file = canonical
		? path.join(markersDir(canonical), TSC_PEAK_LOG)
		: null;
	logPaths.set(root, file);
	return file;
}

export function readTscPeaks(
	file: string,
): { rows: TscPeak[]; bad: number } | null {
	const read = readJsonl(file);
	if (read === null) return null;
	const rows = read.rows.filter(
		(r) => typeof r.peakMb === "number" && typeof r.cold === "boolean",
	) as unknown as TscPeak[];
	return { rows, bad: read.bad.length + read.rows.length - rows.length };
}

const inWindow = (row: TscPeak, now: number) => {
	const at = Date.parse(row.at);
	return at >= now - WINDOW_MS && at <= now;
};

export const windowRows = (rows: readonly TscPeak[], now: number) =>
	rows.filter((r) => inWindow(r, now));

const pricedRows = (rows: readonly TscPeak[]) =>
	rows.filter((r) => r.cold && r.capKilled !== true);

/** #7340 */
function derivedColdMb(
	rows: readonly TscPeak[],
	{ major, seedMb, now }: { major: number; seedMb: number; now: number },
): number {
	const peaks = pricedRows(windowRows(rows, now))
		.filter((r) => r.major === major)
		.map((r) => r.peakMb);
	if (peaks.length >= MIN_SAMPLES) return p99Of(peaks) + TSC_MARGIN_MB;
	return Math.max(seedMb, ...peaks.map((mb) => mb + TSC_MARGIN_MB));
}

let cached: { file: string; stamp: string; rows: TscPeak[] } | null = null;

function readTscPeakRows(root: string): TscPeak[] {
	const file = tscPeakLogPath(root);
	if (file === null) return [];
	try {
		const { mtimeMs, size } = fs.statSync(file);
		const stamp = `${mtimeMs}:${size}`;
		if (cached?.file === file && cached.stamp === stamp) return cached.rows;
		const rows = readTscPeaks(file)?.rows ?? [];
		cached = { file, stamp, rows };
		return rows;
	} catch {
		return [];
	}
}

export function coldTscMb(
	major: number | null | undefined,
	root: string | undefined,
): number {
	const seeds = [...TSC_PEAKS_MB].filter(
		([m]) => major == null || !TSC_PEAKS_MB.has(major) || m === major,
	);
	const rows = root === undefined ? [] : readTscPeakRows(root);
	const now = Date.now();
	return Math.max(
		...seeds.map(([m, seedMb]) =>
			derivedColdMb(rows, { major: m, seedMb, now }),
		),
	);
}

export const warmTscMb = (
	major: number | null | undefined,
	root: string | undefined,
): number | null =>
	major != null && TSC_WARM_MAJORS.has(major)
		? coldTscMb(major, root) - TSC_WARM_GAP_MB
		: null;

export function outgrown(
	rows: readonly TscPeak[],
	now: number,
): { cold: number; over: (TscPeak & { derivedMb: number })[] } {
	const over: (TscPeak & { derivedMb: number })[] = [];
	let cold = 0;
	for (const [major, seedMb] of TSC_PEAKS_MB) {
		const priced = pricedRows(rows).filter((r) => r.major === major);
		for (const [i, row] of priced.entries()) {
			if (!inWindow(row, now)) continue;
			cold += 1;
			const derivedMb = derivedColdMb(priced.slice(0, i), {
				major,
				seedMb,
				now: Date.parse(row.at),
			});
			if (row.peakMb > derivedMb) over.push({ ...row, derivedMb });
		}
	}
	return { cold, over };
}

export function capKills(rows: readonly TscPeak[]) {
	const capped = rows.filter((r) => typeof r.capMb === "number");
	return {
		capped: capped.length,
		killed: capped.filter((r) => r.capKilled === true).length,
	};
}
