import type { Landing } from "./duet-dispatch.mts";
import { buildLineRe } from "./marker-line.js";
import { buildStandaloneLine } from "./standalone-line.js";

export const TITLE = "Duet dispatch due";
export const CREDIT_MAP = 7869;
export const MAP_COMMENTS = `repos/{owner}/{repo}/issues/${CREDIT_MAP}/comments`;
const LAST_DAY = "2027-01-08";
const CREDIT_END = `${new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "short",
	year: "numeric",
	timeZone: "UTC",
}).format(Date.parse(LAST_DAY))} 11:59 PM PST`;
// guess, #8004
export const EVERY_MS = 3_600_000;
export const EVERY_TEXT = "an hour";
// guess, #7891
const REPORT_WAIT_MS = 24 * 3_600_000;

const TICKETS = "(#\\d+(?:,[ \\t]*#\\d+)*)";
const RUN_LINE = buildLineRe(
	"Duet run",
	`\\S+[ \\t]+(\\d{4}-\\d{2}-\\d{2})[ \\t]*[—–-][ \\t]*sent[ \\t]+${TICKETS}`,
	"gm",
);
const KEPT_LOCAL_LINE = buildLineRe("Duet kept local", TICKETS, "gm");

export interface MapComment {
	readonly body: string;
	readonly at: number;
}

interface RunRecords {
	readonly sent: ReadonlyArray<{
		readonly day: string;
		readonly at: number;
		readonly tickets: readonly number[];
	}>;
	readonly keptLocal: readonly number[];
}

const ticketNumbers = (list = ""): number[] =>
	[...list.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));

export const runRecordsOf = (comments: readonly MapComment[]): RunRecords => ({
	sent: comments.flatMap(({ body, at }) =>
		[...body.matchAll(RUN_LINE)].map((m) => ({
			day: m[1] ?? "",
			at,
			tickets: ticketNumbers(m[2]),
		})),
	),
	keptLocal: comments.flatMap(({ body }) =>
		[...body.matchAll(KEPT_LOCAL_LINE)].flatMap((m) => ticketNumbers(m[1])),
	),
});

export const keptLocalOf = (records: RunRecords): ReadonlySet<number> =>
	new Set(records.keptLocal);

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

export const isCreditOver = (nowMs: number): boolean =>
	pacificDay(nowMs) > LAST_DAY;

export const isSentToday = (records: RunRecords, nowMs: number): boolean =>
	records.sent.some((r) => r.day === pacificDay(nowMs));

export interface Thread {
	readonly ticket: number;
	readonly landing: Landing;
}

function isSettleable(
	{ ticket, landing }: Thread,
	records: RunRecords,
	nowMs: number,
): boolean {
	if (landing.kind === "queued") return false;
	if (landing.kind !== "not-pushed") return true;
	const sentAt = records.sent
		.filter((r) => r.tickets.includes(ticket))
		.map((r) => r.at);
	return nowMs - Math.max(0, ...sentAt) >= REPORT_WAIT_MS;
}

function buildDueBody(why: string, procedure: string): string {
	return [
		"Filed automatically by `scripts/report-duet-dispatch-due.mts`. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`## ${why}`,
		"",
		"## What to do",
		"",
		`Run the procedure in ${procedure}. This issue closes once step 7 records the run on the Duet credit map (#${CREDIT_MAP}).`,
		"",
		buildStandaloneLine("the Duet credit's daily dispatch (#7891)."),
	].join("\n");
}

export interface DueReads {
	readonly comments: () => readonly MapComment[];
	readonly threads: () => readonly Thread[];
	readonly eligible: (keptLocal: ReadonlySet<number>) => readonly number[];
}

export function decideDueIssue(
	nowMs: number,
	procedure: string,
	reads: DueReads,
): DueAction {
	const today = pacificDay(nowMs);
	if (isCreditOver(nowMs))
		return { kind: "close", reason: `The Duet credit ended on ${CREDIT_END}` };
	const records = runRecordsOf(reads.comments());
	if (isSentToday(records, nowMs))
		return {
			kind: "close",
			reason: `#${CREDIT_MAP} records a Duet run that sent tickets on ${today}`,
		};
	const file = (what: string, tickets: readonly number[]): DueAction => {
		const reason = `No Duet run has sent a ticket on ${today} (Pacific), and ${what}: ${tickets.map((n) => `#${n}`).join(", ")}`;
		return { kind: "file", reason, body: buildDueBody(reason, procedure) };
	};
	const unsettled = reads
		.threads()
		.filter((t) => isSettleable(t, records, nowMs))
		.map((t) => t.ticket);
	if (unsettled.length > 0)
		return file("threads wait to be settled", unsettled);
	const eligible = reads.eligible(keptLocalOf(records));
	return eligible.length > 0
		? file("a thread may take these tickets", eligible)
		: {
				kind: "close",
				reason: "No ticket a Duet thread may take, and no thread to settle",
			};
}
