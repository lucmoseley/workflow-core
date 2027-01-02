import path from "node:path";
import { buildGateLines } from "./gate-lines.mts";
import { isUnder } from "./is-under.mts";
import { gateLineOf } from "./issue-gate.js";
import { asObject } from "./json-shape.mts";
import { DROPPED_PREFIX, droppedRefsOf, queueBranch } from "./landing-refs.js";
import { parsePathsLine } from "./rulings.mts";

// measured: $500 a week ÷ 7 ÷ $5.17 a thread ($62.07 over 12 threads) = 13.8, #8314
export const THREADS_PER_ACCOUNT_DAY = 13;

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
	| (Named & { readonly eligible: true; readonly reached: readonly string[] })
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
	if (paths.length === 1 && paths[0] === "none")
		return skip("changes no tracked file");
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
	// #7903
	const reached = paths.filter(tree.isReached);
	return { number, title, paths, eligible: true, reached };
}

const judgeUnlessLocal = (
	ticket: Ticket,
	tree: Tree,
	keptLocal: ReadonlySet<number>,
): Judged =>
	keptLocal.has(ticket.number)
		? {
				number: ticket.number,
				title: ticket.title,
				paths: [],
				eligible: false,
				why: "an earlier run record keeps it for a local session",
			}
		: judgeTicket(ticket, tree);

export const eligibleTickets = (
	tickets: readonly Ticket[],
	tree: Tree,
	keptLocal: ReadonlySet<number>,
): number[] =>
	tickets
		.filter((t) => judgeUnlessLocal(t, tree, keptLocal).eligible)
		.map((t) => t.number);

export function pickReport(
	tickets: readonly Ticket[],
	tree: Tree,
	limit: number,
	keptLocal: ReadonlySet<number>,
): string {
	const judged = tickets.map((t) => judgeUnlessLocal(t, tree, keptLocal));
	const eligible = judged.filter((j) => j.eligible);
	const taken = eligible.slice(0, limit);
	const skipped = judged.flatMap((j) => (j.eligible ? [] : [j]));
	const lines = [
		`ELIGIBLE (${eligible.length}; taking ${taken.length}, the cap is ${limit} a day per account)`,
		...taken.map(
			(j) =>
				`  #${j.number}  ${j.title}\n      ${j.paths.join(", ")}` +
				(j.reached.length > 0
					? `\n      re-anchor owed: it changes the guard ${j.reached.join(", ")}`
					: ""),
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
	const out = asObject(pickNext);
	const frontier = out?.frontier;
	if (!Array.isArray(frontier))
		throw new Error("pick-next.js --json printed no frontier");
	const dumped = asObject(out?.bodiesDumped);
	if (dumped === null || dumped.error !== null)
		throw new Error(
			`pick-next.js dumped no ticket bodies: ${String(dumped?.error ?? "no bodiesDumped field")}`,
		);
	return frontier.flatMap((raw): Ticket[] => {
		const i = asObject(raw);
		if (
			i === null ||
			typeof i.number !== "number" ||
			typeof i.title !== "string" ||
			!Array.isArray(i.takes) ||
			!i.takes.includes("implement")
		)
			return [];
		return [{ number: i.number, title: i.title, body: bodyOf(i.number) }];
	});
}

// #7907
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function threadMessage(
	tickets: readonly Ticket[],
	brief: string,
): string {
	const head =
		`Start ${tickets.length} thread sessions now, one per ticket below, all at once; do not ask me first. ` +
		"Give each thread this instruction and its own ticket text only. " +
		"INSTRUCTION FOR EACH THREAD: attach only the repository lucmoseley/workflow-core; " +
		`clone it with full history, not shallow; read ${brief} on its main branch and follow it exactly for your ticket number; ` +
		"every step that brief orders is approved, npm ci and the push to queue/duet-<your ticket number> included, so do not ask leave for one; where it says stop or push nothing, do that; " +
		"end with the report that brief asks for as your final message.";
	const parts = tickets.map(
		(t) => `=== TICKET ${t.number}: ${oneLine(t.title)} — ${oneLine(t.body)}`,
	);
	return [head, ...parts].join(" ");
}

const duetName = (ticket: number) => `${DUET_PREFIX}${ticket}`;

export const duetBranch = (ticket: number): string =>
	queueBranch(duetName(ticket));

const DUET_REF = new RegExp(`\\b${queueBranch(DUET_PREFIX)}\\d+\\b`);

export const namesDuetRef = (text: string): boolean => DUET_REF.test(text);

export const isDuetGated = (body: string): boolean =>
	namesDuetRef(gateLineOf(body, "on") ?? "");

export const droppedBranch = (ticket: number) =>
	`${DROPPED_PREFIX}${duetName(ticket)}`;

export function isDroppedBranchOf(
	ticket: number,
	branch: string,
	sha: string,
): boolean {
	return droppedRefsOf(duetName(ticket), sha).includes(branch);
}

export function gateLines(ticket: number, program: string): string {
	return buildGateLines({
		condition: `the Duet thread's ref ${duetBranch(ticket)} lands on main or is dropped`,
		check: `node ${program} status ${ticket}`,
		abandonIf: "the thread's report says it pushed nothing",
		basis:
			"an event, not a window: the queue lander takes every remote `queue/*` ref on each run (`scripts/lib/queue-lander-adapters.js`), so the reading moves within one lander run of the push; no count; time floor none; assumes the thread pushes before its session ends",
	}).join("\n");
}

interface RefState {
	readonly queuedSha: string | null;
	readonly dropped: { readonly branch: string; readonly sha: string } | null;
	readonly lastEvent: {
		readonly event: "land" | "drop";
		readonly sha: string;
	} | null;
}

export type Reading =
	| { readonly ok: true; readonly state: RefState }
	| { readonly ok: false; readonly why: string };

export type Landing =
	| { readonly kind: "landed"; readonly sha: string }
	| {
			readonly kind: "dropped";
			readonly branch: string | null;
			readonly sha: string;
	  }
	| { readonly kind: "queued"; readonly sha: string }
	| { readonly kind: "not-pushed" };

export function landingOf(state: RefState): Landing {
	if (state.queuedSha !== null) return { kind: "queued", sha: state.queuedSha };
	if (state.lastEvent?.event === "land")
		return { kind: "landed", sha: state.lastEvent.sha };
	if (state.dropped !== null) return { kind: "dropped", ...state.dropped };
	if (state.lastEvent?.event === "drop")
		return { kind: "dropped", branch: null, sha: state.lastEvent.sha };
	return { kind: "not-pushed" };
}

function landingLine(ticket: number, landing: Landing): string {
	const ref = duetBranch(ticket);
	const short = (sha: string) => sha.slice(0, 9);
	switch (landing.kind) {
		case "landed":
			return `met: ${ref} landed at ${short(landing.sha)}`;
		case "dropped":
			return landing.branch === null
				? `met: ${ref} dropped at ${short(landing.sha)}`
				: `met: ${ref} dropped to ${landing.branch} at ${short(landing.sha)}`;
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

export function costReport(
	costs: ReadonlyArray<readonly [string, number]>,
): string {
	const usd = (n: number) => `$${n.toFixed(2)}`;
	const total = costs.reduce((sum, [, n]) => sum + n, 0);
	return [
		...costs.map(([file, n]) => `${usd(n)}  ${file}`),
		`${usd(total)}  total, at list price`,
		"",
	].join("\n");
}
