import path from "node:path";
import { repoRoot } from "./git.js";
import { readJsonl } from "./jsonl.js";
import { markersDir } from "./marker-root.js";
import { appendRetained, DAY_MS } from "./retained-jsonl.js";

// guess, workflow-core#7304
export const BIOME_WAIT_MS = 60 * 1000;
const BIOME_WAIT_LOG = ".biome-waits.jsonl";
// guess, workflow-core#7307
const BIOME_WAIT_RETAIN_MS = 30 * DAY_MS;
// guess, workflow-core#7307
export const FALSE_REFUSAL_RATE = 0.001;
// guess, workflow-core#7307
export const CONFIDENCE = 0.95;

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
