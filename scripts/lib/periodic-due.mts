export interface DueIssue {
	number: number;
	closedAt: string | null;
	createdAt: string;
}

export interface DueVerdict {
	due: boolean;
	last: string;
	next: string | null;
	why: string;
}

const DAY_MS = 86_400_000;
const day = (iso: string) => iso.slice(0, 10);

export function judgePeriodic(
	find: (state: "closed" | "open") => DueIssue | null,
	run: {
		title: string;
		days: number;
		neverFiled: { at: string; what: string } | null;
	},
	nowMs: number,
): DueVerdict {
	const closed = find("closed");
	const open = closed ? null : find("open");
	let from: { at: string; last: string } | null = null;
	if (closed?.closedAt)
		from = {
			at: closed.closedAt,
			last: `#${closed.number}, closed ${day(closed.closedAt)}`,
		};
	else if (open)
		from = {
			at: open.createdAt,
			last: `none closed; #${open.number} open since ${day(open.createdAt)}`,
		};
	else if (run.neverFiled)
		from = { at: run.neverFiled.at, last: `none; ${run.neverFiled.what}` };
	if (!from)
		return {
			due: true,
			last: "none",
			next: null,
			why: `no *${run.title}* issue was ever filed`,
		};
	const nextMs = Date.parse(from.at) + run.days * DAY_MS;
	const due = nowMs >= nextMs;
	return {
		due,
		last: from.last,
		next: day(new Date(nextMs).toISOString()),
		why: `${due ? `${run.days} days have passed` : `under ${run.days} days`} since ${day(from.at)}`,
	};
}
