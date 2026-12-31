import type { Outcome } from "./check.js";
import { asObject } from "./json-shape.mts";
import { openResultStore } from "./result-store.mts";

// guess, workflow-core#6226
const ENTRY_LIMIT = 32;

interface Side {
	outcome: Outcome;
	summary: string;
	envelope: Record<string, unknown>;
}

function sideOf(
	value: unknown,
	isOutcome: (v: unknown) => v is Outcome,
): Side | undefined {
	const side = asObject(value);
	const envelope = asObject(side?.envelope);
	if (
		!side ||
		!envelope ||
		!isOutcome(side.outcome) ||
		typeof side.summary !== "string"
	)
		return;
	return { outcome: side.outcome, summary: side.summary, envelope };
}

export function cachedBaseline(
	parts: unknown,
	isOutcome: (v: unknown) => v is Outcome,
	read: () => Side,
): Side {
	const store = openResultStore(process.cwd(), "baseline-cache", ENTRY_LIMIT);
	const hit = sideOf(store.read(parts), isOutcome);
	if (hit) return hit;
	const side = read();
	if (side.outcome !== "BROKEN" && side.outcome !== "SKIP")
		store.write(parts, side);
	return side;
}
