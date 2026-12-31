import { orFallback } from "./caught.js";
import type { TickRecord } from "./concurrency.js";
import { type Match, readLastJsonlRow } from "./jsonl.js";
import { refillPath } from "./refill-dir.js";

export const MINUTE_MS = 60 * 1000;
// guess, workflow-core#2497
export const STALE_MS = 15 * MINUTE_MS;

export const tickFile = (): string => refillPath("concurrency.jsonl");

export const readNewestTick = (match?: Match): TickRecord | null =>
	orFallback(
		() => (readLastJsonlRow(tickFile(), match) ?? null) as TickRecord | null,
		null,
	);

export const isListingRead = (row: Record<string, unknown> | TickRecord) =>
	typeof row.working === "number";

export function readWorkingAt(at: number): number | null {
	const tick = readNewestTick(
		(row) => isListingRead(row) && Date.parse(String(row.at)) <= at,
	);
	return tick && at - Date.parse(tick.at) <= STALE_MS ? tick.working : null;
}
