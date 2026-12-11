import path from "node:path";
import { readJsonl } from "./jsonl.js";
import { markersDir } from "./marker-root.js";
import { appendRetained, DAY_MS } from "./retained-jsonl.js";
import { repoRoot } from "./test-pass-marker.js";

// guess, workflow-core#7304
export const BIOME_WAIT_MS = 60 * 1000;
const BIOME_WAIT_LOG = ".biome-waits.jsonl";
// guess, workflow-core#7307
const BIOME_WAIT_RETAIN_MS = 30 * DAY_MS;
// guess, workflow-core#7307
export const FALSE_REFUSAL_RATE = 0.001;
// guess, workflow-core#7307
export const CONFIDENCE = 0.95;
// guess, workflow-core#7307
const BISECTION_STEPS = 64;

interface WaitEnd {
	mb: number;
	climbMb: number;
}

interface WaitCommon {
	at: string;
	endAt: string;
	session: string | null;
	route: "staged" | "run";
	waitedMs: number;
	boundMs: number;
	rungMb: number;
}

export type BiomeWait = WaitCommon &
	(
		| { outcome: "launched" | "refused"; start: WaitEnd; end: WaitEnd }
		| { outcome: "unread"; start: WaitEnd | null; end: null }
	);

export function biomeWaitLogPath(root: string): string | null {
	const canonical = repoRoot(root);
	return canonical ? path.join(markersDir(canonical), BIOME_WAIT_LOG) : null;
}

export const recordBiomeWait = (file: string | null, row: BiomeWait): boolean =>
	appendRetained(file, { ...row }, BIOME_WAIT_RETAIN_MS);

export function readBiomeWaits(
	file: string,
): { rows: BiomeWait[]; bad: number } | null {
	const read = readJsonl(file);
	if (read === null) return null;
	const rows = read.rows.filter(
		(r) =>
			typeof r.waitedMs === "number" &&
			typeof r.boundMs === "number" &&
			typeof r.outcome === "string",
	) as unknown as BiomeWait[];
	return { rows, bad: read.bad.length + read.rows.length - rows.length };
}

export const MAX_BOUNDS_TAIL_RUNS = Math.ceil(
	Math.log(1 - CONFIDENCE) / Math.log(1 - FALSE_REFUSAL_RATE),
);

export function tailWait(rows: readonly BiomeWait[]): BiomeWait {
	const sorted = [...rows].sort((a, b) => a.waitedMs - b.waitedMs);
	const rank = Math.ceil((1 - FALSE_REFUSAL_RATE) * sorted.length) - 1;
	return sorted[Math.max(rank, 0)] as BiomeWait;
}

function binomialAtLeast(k: number, n: number, p: number): number {
	let below = 0;
	let pmf = (1 - p) ** n;
	for (let i = 0; i < k; i++) {
		below += pmf;
		pmf *= ((n - i) / (i + 1)) * (p / (1 - p));
	}
	return 1 - below;
}

export function clopperPearsonFloor(k: number, n: number): number {
	if (k === 0) return 0;
	let lo = 0;
	let hi = 1;
	for (let i = 0; i < BISECTION_STEPS; i++) {
		const mid = (lo + hi) / 2;
		if (binomialAtLeast(k, n, mid) < 1 - CONFIDENCE) lo = mid;
		else hi = mid;
	}
	return lo;
}
