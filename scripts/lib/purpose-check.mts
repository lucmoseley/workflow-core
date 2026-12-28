import { objectOrThrow, objectsOrThrow, oneOf } from "./json-shape.mts";
import { malformedAnswerError } from "./outcome-error.js";

export const DATASET = "docs/data/purpose-check.jsonl";
const AIMS = ["fast", "right", "cheap", "light"] as const;
const STATES = ["on track", "slipping", "not measured"] as const;

interface AimReading {
	aim: (typeof AIMS)[number];
	state: (typeof STATES)[number];
	figure: string;
}
export interface PurposeRow {
	date: string;
	issue: number;
	aims: AimReading[];
}

export function parsePurposeRows(
	rows: unknown[] | undefined,
	what: string,
): PurposeRow[] {
	return (rows ?? []).map((r, i) => {
		const at = `${what}: row ${i}`;
		const o = objectOrThrow(r, at, { date: "string", issue: "number" });
		const aims = objectsOrThrow(o.aims, `${at}: aims`, {
			figure: "string",
		}).map((a) => ({
			aim: oneOf(AIMS, a.aim, `${at}: aim`),
			state: oneOf(STATES, a.state, `${at}: state`),
			figure: a.figure,
		}));
		const missing = AIMS.filter((aim) => !aims.some((a) => a.aim === aim));
		if (missing.length > 0)
			throw malformedAnswerError(`${at}: no reading for ${missing.join(", ")}`);
		return { date: o.date, issue: o.issue, aims };
	});
}

export function buildAimsLine(rows: PurposeRow[]): string | null {
	const newest = rows.at(-1);
	const slipping = newest?.aims.filter((a) => a.state === "slipping") ?? [];
	return newest === undefined || slipping.length === 0
		? null
		: `Slipping in the quarter to ${newest.date} (#${newest.issue}): ${slipping
				.map((a) => `${a.aim}: ${a.figure}`)
				.join("; ")}.`;
}
