import path from "node:path";
import { isUnder } from "./is-under.mts";
import { asObject } from "./json-shape.mts";
import { parsePathsLine } from "./rulings.mts";

// measured: $75 a day ÷ $7.04 a thread ($14.07 over 2 threads) = 10.7, #7890
export const THREADS_PER_ACCOUNT_DAY = 10;

const BRIEF_REL = "docs/agents/duet-thread-brief.md";

const DUET_PREFIX = "duet-";

export interface Ticket {
	readonly number: number;
	readonly title: string;
	readonly body: string;
}

interface Named {
	readonly number: number;
	readonly title: string;
	readonly paths: readonly string[];
}

type Judged =
	| (Named & { readonly eligible: true })
	| (Named & { readonly eligible: false; readonly why: string });

export interface Tree {
	readonly isFile: (rel: string) => boolean;
	readonly isReached: (rel: string) => boolean;
}

const DATA_FILE = /\.(?:json|jsonl|md)$/;

function judgeTicket(ticket: Ticket, tree: Tree): Judged {
	const { number, title } = ticket;
	const paths = parsePathsLine(ticket.body).map((t) => t.path);
	const skip = (why: string): Judged => ({
		number,
		title,
		paths,
		eligible: false,
		why,
	});
	if (paths.length === 0) return skip("no Paths: line names its files");
	const outside = paths.filter(
		(p) => path.posix.normalize(p) !== p || !isUnder(p, ["scripts"]),
	);
	if (outside.length > 0)
		return skip(`outside scripts/: ${outside.join(", ")}`);
	const notFiles = paths.filter((p) => !tree.isFile(p));
	if (notFiles.length > 0)
		return skip(
			`names no tracked file, so its reach cannot be tested: ${notFiles.join(", ")}`,
		);
	const data = paths.filter((p) => DATA_FILE.test(p));
	if (data.length > 0) return skip(`not code: ${data.join(", ")}`);
	const reached = paths.filter(tree.isReached);
	if (reached.length > 0)
		return skip(
			`a guard digest reaches ${reached.join(", ")}, so its commit expires guard-registry anchors`,
		);
	return { number, title, paths, eligible: true };
}

export function pickReport(
	tickets: readonly Ticket[],
	tree: Tree,
	limit: number,
): string {
	const judged = tickets.map((t) => judgeTicket(t, tree));
	const eligible = judged.filter((j) => j.eligible);
	const taken = eligible.slice(0, limit);
	const skipped = judged.flatMap((j) => (j.eligible ? [] : [j]));
	const lines = [
		`ELIGIBLE (${eligible.length}; taking ${taken.length}, the cap is ${limit} a day per account)`,
		...taken.map(
			(j) => `  #${j.number}  ${j.title}\n      ${j.paths.join(", ")}`,
		),
		...eligible
			.slice(limit)
			.map((j) => `  over the cap: #${j.number}  ${j.title}`),
		"",
		`SKIPPED (${skipped.length})`,
		...skipped.map((j) => `  #${j.number}  ${j.why}`),
	];
	return `${lines.join("\n")}\n`;
}

export function implementTickets(
	pickNext: unknown,
	bodyOf: (ticket: number) => string,
): Ticket[] {
	const frontier = asObject(pickNext)?.frontier;
	if (!Array.isArray(frontier))
		throw new Error("pick-next.js --json printed no frontier");
	return frontier.flatMap((raw): Ticket[] => {
		const i = asObject(raw);
		if (
			i === null ||
			typeof i.number !== "number" ||
			!Array.isArray(i.takes) ||
			!i.takes.includes("implement")
		)
			return [];
		return [
			{ number: i.number, title: String(i.title), body: bodyOf(i.number) },
		];
	});
}

const UNSAFE: ReadonlyArray<readonly [RegExp, string]> = [
	[/`/g, ""],
	[/'/g, "’"],
	[/"/g, "”"],
	[/\$/g, "＄"],
	[/\\/g, "⧵"],
	[/\s+/g, " "],
];

const flatten = (text: string) =>
	UNSAFE.reduce((s, [re, to]) => s.replace(re, to), text).trim();

export function threadMessage(tickets: readonly Ticket[]): string {
	const head =
		`Start ${tickets.length} thread sessions now, one per ticket below, all at once; do not ask me first. ` +
		"Give each thread this instruction and its own ticket text only. " +
		"INSTRUCTION FOR EACH THREAD: attach only the repository lucmoseley/workflow-core; " +
		`clone it with full history, not shallow; read ${BRIEF_REL} on its main branch and follow it exactly for your ticket number; ` +
		"end with the report that brief asks for as your final message.";
	const parts = tickets.map(
		(t) => `=== TICKET ${t.number}: ${flatten(t.title)} — ${flatten(t.body)}`,
	);
	return [head, ...parts].join(" ");
}

export const duetBranch = (ticket: number) => `queue/${DUET_PREFIX}${ticket}`;

export const droppedBranch = (ticket: number) =>
	`dropped/${DUET_PREFIX}${ticket}`;

const KEYED_SUFFIX = /^-[0-9a-f]{9}$/;

export function isDroppedBranchOf(ticket: number, branch: string): boolean {
	const plain = droppedBranch(ticket);
	return (
		branch === plain ||
		(branch.startsWith(plain) && KEYED_SUFFIX.test(branch.slice(plain.length)))
	);
}

export function gateLines(ticket: number): string {
	return [
		`**Gated on:** the Duet thread's ref ${duetBranch(ticket)} lands on main or is dropped — check: \`node scripts/duet-dispatch.mts status ${ticket}\` — abandon if: the thread's report says it pushed nothing`,
		"**Gate basis:** an event, not a window: the queue lander takes every remote `queue/*` ref on each run (`scripts/lib/queue-lander-adapters.js`), so the reading moves within one lander run of the push; no count; time floor none; assumes the thread pushes before its session ends",
	].join("\n");
}

export interface RefState {
	readonly queuedSha: string | null;
	readonly droppedSha: string | null;
	readonly lastEvent: {
		readonly event: "land" | "drop";
		readonly sha: string;
	} | null;
}

export type Reading =
	| { readonly ok: true; readonly state: RefState }
	| { readonly ok: false; readonly why: string };

type Landing =
	| { readonly kind: "landed"; readonly sha: string }
	| { readonly kind: "dropped"; readonly sha: string }
	| { readonly kind: "queued"; readonly sha: string }
	| { readonly kind: "not-pushed" };

function landingOf(state: RefState): Landing {
	if (state.queuedSha !== null) return { kind: "queued", sha: state.queuedSha };
	if (state.lastEvent?.event === "land")
		return { kind: "landed", sha: state.lastEvent.sha };
	const dropped =
		state.droppedSha ??
		(state.lastEvent?.event === "drop" ? state.lastEvent.sha : null);
	if (dropped !== null) return { kind: "dropped", sha: dropped };
	return { kind: "not-pushed" };
}

function landingLine(ticket: number, landing: Landing): string {
	const ref = duetBranch(ticket);
	const short = (sha: string) => sha.slice(0, 9);
	switch (landing.kind) {
		case "landed":
			return `met: ${ref} landed at ${short(landing.sha)}`;
		case "dropped":
			return `met: ${ref} dropped to ${droppedBranch(ticket)} at ${short(landing.sha)}`;
		case "queued":
			return `unmet: ${ref} queued at ${short(landing.sha)}`;
		case "not-pushed":
			return `unmet: ${ref} not pushed`;
	}
}

export function statusReport(
	readings: ReadonlyArray<readonly [number, Reading]>,
): { readonly text: string; readonly code: 0 | 1 } {
	const lines = readings.map(([n, r]) =>
		r.ok
			? landingLine(n, landingOf(r.state))
			: `unmet: ${duetBranch(n)} unread — ${r.why}`,
	);
	return {
		text: `${lines.join("\n")}\n`,
		code: readings.every(([, r]) => r.ok) ? 0 : 1,
	};
}
