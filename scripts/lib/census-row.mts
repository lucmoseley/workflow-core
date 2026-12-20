import { createRequire } from "node:module";
import type { Snapshot } from "./census-digest.js";
import type {
	MovedPayload,
	Payload,
	PayloadFault,
	ReplayRow,
} from "./census-replay.mts";
import { SHORT_SHA } from "./git.js";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed } from "./git-ceiling.js";
import { scriptPath } from "./script-path.js";

const require = createRequire(import.meta.url);
// #6526
const replayLib = (): typeof import("./census-replay.mts") =>
	require("./census-replay.mts");
const digestLib = (): typeof import("./census-digest.js") =>
	require("./census-digest.js");

export interface AnchoredRow {
	anchoredAt?: string;
	payloads?: unknown;
}

// ruling:R8089-1
export function ownMovedAt(
	snap: Snapshot,
	rel: string,
	row: { digest?: string; ownDigest?: string },
): boolean {
	const { digestAt, ownDigestAt } = digestLib();
	if (digestAt(snap, rel) === row.digest) return false;
	if (row.ownDigest === undefined) return true;
	return ownDigestAt(snap, rel) !== row.ownDigest;
}

export type RowMove =
	| { move: "moved" }
	| { move: "still" }
	| { move: "replay"; payloads: Payload[] }
	| { move: "unchecked" };

// #7746
export function classifyTouchedRow(
	rel: string,
	{
		was,
		now,
		unhashed,
	}: { was: string | null; now: string | null; unhashed: boolean },
	payloads: unknown,
): RowMove {
	if (was !== now) return { move: "moved" };
	if (now === null || !unhashed) return { move: "still" };
	const picked = replayLib().payloadsOf(rel, payloads);
	return picked.length > 0
		? { move: "replay", payloads: picked }
		: { move: "unchecked" };
}

export const isExpired = (row: { digest?: string }, now: string | null) =>
	now !== row.digest;

// #7775
export const isReplayAsked = (
	move: RowMove["move"],
	now: string | null,
	row: { digest?: string },
) =>
	move === "replay" ||
	(move === "moved" && now !== null && isExpired(row, now));

type StayWhy = "gone" | "no-payloads" | "no-anchor" | "anchor-absent";

export type MovedWhy = "reworded" | "outcome-moved" | "own-moved";

const OWED: readonly MovedWhy[] = ["outcome-moved", "own-moved"];

export type Verdict =
	| { why: "unchanged" }
	| { why: MovedWhy; payloads: string[]; moved: MovedPayload[] }
	| { why: "unreplayed" }
	| { why: StayWhy }
	| { why: "payload-fault"; fault: PayloadFault };

export type Why = Verdict["why"];

export const isUnchecked = (why: Why | undefined) =>
	why === "no-anchor" || why === "no-payloads" || why === "anchor-absent";

export const STAY_WHY: Record<StayWhy | "payload-fault", string> = {
	gone: "its guard is gone",
	"no-payloads": "it carries no payloads to replay",
	"no-anchor": "it records no anchor commit to replay against",
	"anchor-absent": "its anchor commit is not in this repository",
	"payload-fault": "a payload of its cannot be read",
};

interface Plan {
	verdicts: Record<string, Verdict>;
	present: Record<string, ReplayRow>;
}

function askReplays(rows: Record<string, AnchoredRow>): Plan {
	const verdicts: Record<string, Verdict> = {};
	const present: Record<string, ReplayRow> = {};
	for (const [rel, row] of Object.entries(rows)) {
		let replay: ReplayRow | null;
		try {
			replay = replayLib().replayRowOf(rel, row);
		} catch (e) {
			if (!(e instanceof replayLib().PayloadFault)) throw e;
			verdicts[rel] = { why: "payload-fault", fault: e };
			continue;
		}
		if (replay) present[rel] = replay;
		else verdicts[rel] = { why: row.anchoredAt ? "no-payloads" : "no-anchor" };
	}
	return { verdicts, present };
}

function firstFault(verdicts: Record<string, Verdict>): PayloadFault | null {
	for (const verdict of Object.values(verdicts))
		if (verdict.why === "payload-fault") return verdict.fault;
	return null;
}

function dropAbsent(
	root: string,
	{ verdicts, present }: Plan,
	ceiling: GitCeiling,
): Plan {
	const split = replayLib().splitPresent(root, present, ceiling);
	const absent: Record<string, Verdict> = {};
	for (const rel of Object.keys(split.absent))
		absent[rel] = { why: "anchor-absent" };
	return { verdicts: { ...verdicts, ...absent }, present: split.present };
}

export interface SettledVerdicts {
	verdicts: Record<string, Verdict>;
	passed: InstanceType<typeof CeilingPassed> | null;
}

function unreplayed(
	{ verdicts, present }: Plan,
	passed: InstanceType<typeof CeilingPassed> | null,
): SettledVerdicts {
	const left: Record<string, Verdict> = {};
	for (const rel of Object.keys(present)) left[rel] = { why: "unreplayed" };
	return { verdicts: { ...verdicts, ...left }, passed };
}

function settledVerdict(
	moved: MovedPayload[] | undefined,
	cut: boolean,
	ownMoved: boolean,
): Verdict {
	if (!moved) return cut ? { why: "unreplayed" } : { why: "unchanged" };
	const { outcomeText } = replayLib();
	const outcomeMoved = moved.some(
		(p) => outcomeText(p.was) !== outcomeText(p.now),
	);
	let why: MovedWhy = ownMoved ? "own-moved" : "reworded";
	if (outcomeMoved) why = "outcome-moved";
	return { why, payloads: moved.map((p) => p.name), moved };
}

export const isMoved = (
	verdict: Verdict | undefined,
): verdict is Extract<Verdict, { why: MovedWhy }> =>
	verdict?.why === "reworded" ||
	verdict?.why === "outcome-moved" ||
	verdict?.why === "own-moved";

export const isOwedWhy = (why: Why | undefined): why is MovedWhy =>
	why !== undefined && (OWED as readonly string[]).includes(why);

type OwnMoved = (rel: string) => boolean;

function settlePlan(
	root: string,
	at: { sha: string; rev: string },
	plan: Plan,
	{ ceiling, ownMoved }: { ceiling: GitCeiling; ownMoved: OwnMoved },
): SettledVerdicts {
	const {
		moved,
		unreplayed: cut,
		passed,
	} = replayLib().replaySettled(root, at, plan.present, { ceiling });
	const verdicts = { ...plan.verdicts };
	for (const rel of Object.keys(plan.present))
		verdicts[rel] = settledVerdict(
			moved[rel],
			cut.includes(rel),
			ownMoved(rel),
		);
	return { verdicts, passed };
}

export function replayVerdicts(
	root: string,
	at: { sha: string; rev: string } | null,
	rows: Record<string, AnchoredRow>,
	{
		ceiling,
		passed = null,
		refuseFault = false,
		ownMoved = () => true,
	}: {
		ceiling: GitCeiling;
		passed?: InstanceType<typeof CeilingPassed> | null;
		refuseFault?: boolean;
		ownMoved?: OwnMoved;
	},
): SettledVerdicts {
	const asked = askReplays(rows); // ruling:R7996-1
	const fault = refuseFault ? firstFault(asked.verdicts) : null;
	if (fault) throw fault;
	if (Object.keys(asked.present).length === 0)
		return { verdicts: asked.verdicts, passed };
	if (passed !== null || at === null) return unreplayed(asked, passed);
	let plan: Plan;
	try {
		plan = dropAbsent(root, asked, ceiling);
	} catch (e) {
		if (!(e instanceof CeilingPassed)) throw e;
		return unreplayed(asked, e);
	}
	return settlePlan(root, at, plan, { ceiling, ownMoved });
}

interface MeasuredRow extends AnchoredRow {
	digest?: string;
	ownDigest?: string;
}

interface Sides {
	before: Snapshot;
	after: Snapshot;
}

interface ReadRows {
	rels: Set<string>;
	passed: SettledVerdicts["passed"];
}

const noRows = (): ReadRows => ({ rels: new Set(), passed: null });

function orNoRowsOnFault(read: () => ReadRows): ReadRows {
	try {
		return read();
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault)) throw e;
		return noRows();
	}
}

const tipOf = (commit: string) => ({
	sha: commit,
	rev: commit.slice(0, SHORT_SHA),
});

export function readMovedNone(
	root: string,
	{ before, after }: Sides,
	rows: Record<string, MeasuredRow>,
	{
		ceiling,
		passed = null,
	}: { ceiling: GitCeiling; passed?: SettledVerdicts["passed"] },
): ReadRows {
	const { ownDigestAt } = digestLib();
	const anchoredAt = before.commit;
	const tip = after.commit;
	if (anchoredAt === null || tip === null) return noRows();
	const ownStill = Object.entries(rows).filter(
		([rel]) => ownDigestAt(before, rel) === ownDigestAt(after, rel),
	);
	return orNoRowsOnFault(() => {
		const since = replayVerdicts(
			root,
			tipOf(tip),
			Object.fromEntries(
				ownStill.map(([rel, { payloads }]) => [rel, { anchoredAt, payloads }]),
			),
			{ ceiling, passed, ownMoved: () => false },
		);
		const rels = ownStill
			.map(([rel]) => rel)
			.filter((rel) => {
				const why = since.verdicts[rel]?.why;
				return why === "unchanged" || why === "reworded";
			});
		return { rels: new Set(rels), passed: since.passed };
	});
}

// #8297
export function readLeftOwed(
	root: string,
	sides: Sides,
	rows: Record<string, MeasuredRow>,
	ceiling: GitCeiling,
): ReadRows {
	const { digestAt, ownDigestAt } = digestLib();
	const { before, after } = sides;
	const parent = before.commit;
	if (parent === null) return noRows();
	const stale = Object.entries(rows).filter(([rel, row]) => {
		const was = digestAt(before, rel);
		return (
			was !== null &&
			isExpired(row, was) &&
			ownDigestAt(before, rel) === ownDigestAt(after, rel)
		);
	});
	if (stale.length === 0) return noRows();
	return orNoRowsOnFault(() => {
		const then = replayVerdicts(
			root,
			tipOf(parent),
			Object.fromEntries(stale),
			{
				ceiling,
				ownMoved: (rel) => ownMovedAt(before, rel, rows[rel] ?? {}),
			},
		);
		const owed = stale.filter(([rel]) => isOwedWhy(then.verdicts[rel]?.why));
		return readMovedNone(root, sides, Object.fromEntries(owed), {
			ceiling,
			passed: then.passed,
		});
	});
}

const CENSUS_SCRIPT = "check-instruction-surface.js";

export const rebaselineCommand = (rels: string[]) =>
	`node ${scriptPath(CENSUS_SCRIPT)} --rebaseline --only ${rels.join(",")}`;

type Owed = "re-anchor" | "payloads" | "verdict";

export function remedyOf(
	owed: Owed,
	rels: string[],
	{
		anchors,
		source,
		pointer = false,
	}: { anchors: string; source?: string; pointer?: boolean },
): string {
	const one = rels.length === 1;
	const subject = one ? (rels[0] ?? "") : "each row";
	const row = one ? "that row alone" : "those rows";
	const cmd = rebaselineCommand(rels);
	const via = (what: string) =>
		pointer
			? ` (node ${scriptPath(CENSUS_SCRIPT)} --touched-by <its commit> ${what})`
			: "";
	if (owed === "payloads")
		return `Give ${subject} payloads in ${anchors} from ${source ?? "the census"} Part 2, so a replay${via("then runs them")} checks its output, and commit ${anchors}.`;
	if (owed === "verdict")
		return `Check that ${one ? `${subject}'s` : "each row's"} new output is the one meant${via("prints it")}, then rewrite ${one ? "its" : "each"} verdict in ${anchors} from it, re-anchor ${row} with  ${cmd}  so the anchor commit moves to the output measured, and commit ${anchors}.`;
	return `Re-measure ${subject}${via("says how")}, then re-anchor ${row} with  ${cmd}  and commit ${anchors}.`;
}
