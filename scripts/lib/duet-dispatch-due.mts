import { hasLine } from "./marker-line.js";
import { docCitation } from "./script-path.js";
import { buildStandaloneLine } from "./standalone-line.js";

export const TITLE = "Duet dispatch due";
export const CREDIT_MAP = 7869;
const LAST_DAY = "2027-01-08";
const CREDIT_END = "8 Jan 2027 11:59 PM PST";
// guess, #8004
export const EVERY_MS = 3_600_000;
export const EVERY_TEXT = "an hour";

export interface MapComment {
	body: string;
	createdAt: string;
}

type DueAction =
	| { kind: "close"; reason: string }
	| { kind: "file"; today: string; body: string };

const pacificDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Los_Angeles",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

const pacificDay = (ms: number): string => pacificDate.format(ms);

function buildDueBody(today: string): string {
	return [
		"Filed automatically by `scripts/report-duet-dispatch-due.mts`. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`## No Duet dispatch is recorded on the Duet credit map (#${CREDIT_MAP}) for ${today} (Pacific)`,
		"",
		"## What to do",
		"",
		`Run the procedure in ${docCitation("agents/duet-dispatch.md")}. This issue closes once step 7 records the run on the Duet credit map (#${CREDIT_MAP}).`,
		"",
		buildStandaloneLine("the Duet credit's daily dispatch (#7891)."),
	].join("\n");
}

export function decideDueIssue(
	nowMs: number,
	readComments: () => MapComment[],
): DueAction {
	const today = pacificDay(nowMs);
	if (today > LAST_DAY)
		return { kind: "close", reason: `The Duet credit ended on ${CREDIT_END}` };
	const isRunRecorded = readComments().some(
		(c) =>
			hasLine(c.body, "Duet run", "") &&
			pacificDay(Date.parse(c.createdAt)) === today,
	);
	return isRunRecorded
		? {
				kind: "close",
				reason: `A Duet run is recorded on #${CREDIT_MAP} for ${today}`,
			}
		: { kind: "file", today, body: buildDueBody(today) };
}
