import { buildLineRe } from "./marker-line.js";
import { buildStandaloneLine } from "./standalone-line.js";

export const TITLE = "Duet dispatch due";
export const CREDIT_MAP = 7869;
const LAST_DAY = "2027-01-08";
const CREDIT_END = `${new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "short",
	year: "numeric",
	timeZone: "UTC",
}).format(Date.parse(LAST_DAY))} 11:59 PM PST`;
// guess, workflow-core#8004
export const EVERY_MS = 3_600_000;
export const EVERY_TEXT = "an hour";

const RUN_LINE = buildLineRe(
	"Duet run",
	"\\S+[ \\t]+(\\d{4}-\\d{2}-\\d{2})\\b",
	"gm",
);

type DueAction =
	| { kind: "close"; reason: string }
	| { kind: "file"; reason: string; body: string };

const pacificDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Los_Angeles",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

const pacificDay = (ms: number): string => pacificDate.format(ms);

function buildDueBody(today: string, procedure: string): string {
	return [
		"Filed automatically by `scripts/report-duet-dispatch-due.mts`. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`## No Duet dispatch is recorded on the Duet credit map (#${CREDIT_MAP}) for ${today} (Pacific)`,
		"",
		"## What to do",
		"",
		`Run the procedure in ${procedure}. This issue closes once step 7 records the run on the Duet credit map (#${CREDIT_MAP}).`,
		"",
		buildStandaloneLine("the Duet credit's daily dispatch (workflow-core#7891)."),
	].join("\n");
}

export function decideDueIssue(
	nowMs: number,
	procedure: string,
	readComments: () => string[],
): DueAction {
	const today = pacificDay(nowMs);
	if (today > LAST_DAY)
		return { kind: "close", reason: `The Duet credit ended on ${CREDIT_END}` };
	const isRunRecorded = readComments().some((body) =>
		[...body.matchAll(RUN_LINE)].some((m) => m[1] === today),
	);
	return isRunRecorded
		? {
				kind: "close",
				reason: `A Duet run is recorded on #${CREDIT_MAP} for ${today}`,
			}
		: {
				kind: "file",
				reason: `No Duet run on #${CREDIT_MAP} for ${today}`,
				body: buildDueBody(today, procedure),
			};
}
