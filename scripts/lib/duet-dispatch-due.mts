import { hasLine } from "./marker-line.js";

export const TITLE = "Duet dispatch due";
export const CREDIT_MAP = 7869;
const LAST_DAY = "2027-01-08";
// guess, #8004
export const EVERY_MS = 3_600_000;
export const EVERY_TEXT = "an hour";

export interface MapComment {
	body: string;
	createdAt: string;
}

export type Verdict =
	| { kind: "ended" }
	| { kind: "run"; today: string }
	| { kind: "due"; today: string };

const pacificDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Los_Angeles",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

const pacificDay = (ms: number): string => pacificDate.format(ms);

export const creditEnded = (nowMs: number): boolean =>
	pacificDay(nowMs) > LAST_DAY;

export function judgeDuetDay(
	nowMs: number,
	readComments: () => MapComment[],
): Verdict {
	if (creditEnded(nowMs)) return { kind: "ended" };
	const today = pacificDay(nowMs);
	const run = readComments().some(
		(c) =>
			hasLine(c.body, "Duet run", "") &&
			pacificDay(Date.parse(c.createdAt)) === today,
	);
	return { kind: run ? "run" : "due", today };
}
