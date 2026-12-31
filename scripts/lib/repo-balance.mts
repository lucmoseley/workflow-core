import {
	asObject,
	numberOrNull,
	objectOrThrow,
	objectsOrThrow,
	stringMembers,
} from "./json-shape.mts";

export const STATES = "docs/data/repo-states.json";
const DAY_MS = 86_400_000;
// guess, workflow-core#8623
const CORE_SHARE_LIMIT = 1 / 3;

export interface RepoState {
	repo: string;
	state: string;
	isImportant: boolean;
	blocks: string[];
}
export interface IdleWork {
	repo: string;
	tickets: number | null;
	oldestDays: number;
}
interface Slip {
	repo: string;
	tickets: number;
	oldestDays: number;
}
export interface BalanceRow {
	kind: "balance";
	date: string;
	coreShare: number | null;
	slips: Slip[];
	unread: string[];
}

export function parseStates(v: unknown, what: string): RepoState[] {
	return objectsOrThrow(v, what, { repo: "string", state: "string" }).map(
		(r) => ({
			repo: r.repo,
			state: r.state,
			isImportant: r.important === true,
			blocks: stringMembers(r.blocks),
		}),
	);
}

export function parseIdleWork(
	report: unknown,
	repoOf: Map<string, string>,
	what: string,
): IdleWork[] {
	const trackers = objectsOrThrow(asObject(report)?.trackers, what, {
		repo: "string",
		error: "stringOrNull",
	});
	return trackers.flatMap((t): IdleWork[] => {
		const repo = repoOf.get(t.repo);
		if (repo === undefined) return [];
		if (t.error !== null) return [{ repo, tickets: null, oldestDays: 0 }];
		const idle = objectsOrThrow(t.idle, `${what}: ${t.repo}`, {
			idleMs: "number",
			skip: "stringOrNull",
		}).filter((i) => i.skip === null); // ruling:R8637-4
		const oldestMs = Math.max(0, ...idle.map((i) => i.idleMs));
		return [
			{
				repo,
				tickets: idle.length,
				oldestDays: Math.floor(oldestMs / DAY_MS),
			},
		];
	});
}

function findCounted(states: RepoState[]): Set<string> {
	const active = states.filter((s) => s.isImportant && s.state === "active");
	const isActive = (repo: string) => active.some((s) => s.repo === repo);
	return new Set(
		states
			.filter((s) => isActive(s.repo) || s.blocks.some(isActive))
			.map((s) => s.repo),
	);
}

export function judgeBalance({
	date,
	coreShare,
	states,
	work,
}: {
	date: string;
	coreShare: number | null;
	states: RepoState[];
	work: IdleWork[];
}): BalanceRow {
	const counted = findCounted(states);
	const isOver = coreShare !== null && coreShare > CORE_SHARE_LIMIT;
	const read = new Map(
		work.flatMap((w) => (w.tickets === null ? [] : [[w.repo, w]])),
	);
	return {
		kind: "balance",
		date,
		coreShare,
		slips: work.flatMap(({ repo, tickets, oldestDays }) =>
			isOver && counted.has(repo) && tickets !== null && tickets > 0
				? [{ repo, tickets, oldestDays }]
				: [],
		),
		unread: [...counted].filter((repo) => !read.has(repo)),
	};
}

export function parseBalanceRow(v: unknown, what: string): BalanceRow {
	const o = objectOrThrow(v, what, { date: "string" });
	return {
		kind: "balance",
		date: o.date,
		coreShare: numberOrNull(o.coreShare, `${what}: coreShare`),
		slips: objectsOrThrow(o.slips, `${what}: slips`, {
			repo: "string",
			tickets: "number",
			oldestDays: "number",
		}).map((s) => ({
			repo: s.repo,
			tickets: s.tickets,
			oldestDays: s.oldestDays,
		})),
		unread: stringMembers(o.unread),
	};
}

export function buildBalanceText(row: BalanceRow): string {
	const share =
		row.coreShare === null ? "n/a" : `${(row.coreShare * 100).toFixed(1)}%`;
	const where = row.slips
		.map(
			(s) =>
				`${s.repo} (${s.tickets} ${s.tickets === 1 ? "ticket" : "tickets"}, the oldest for ${s.oldestDays} days)`,
		)
		.join(", ");
	const unread =
		row.unread.length === 0
			? ""
			: ` Ready work not read in ${row.unread.join(", ")}.`;
	return row.slips.length === 0
		? `Balance slipped: none.${unread}`
		: `Balance slipped: workflow-core took ${share} of session hours in the 4 weeks to ${row.date}, over a third, while ready tickets sat unlaunched in ${where}. Nothing is capped (R8623-6).${unread}`;
}
