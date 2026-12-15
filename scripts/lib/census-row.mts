import { createRequire } from "node:module";
import type { Payload, PayloadFault, ReplayRow } from "./census-replay.mts";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed } from "./git-ceiling.js";

const require = createRequire(import.meta.url);
// #6526
const replayLib = (): typeof import("./census-replay.mts") =>
	require("./census-replay.mts");

export interface AnchoredRow {
	anchoredAt?: string;
	payloads?: unknown;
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

type Stay = "gone" | "no-payloads" | "no-anchor" | "anchor-absent";

export type Verdict =
	| { why: "unchanged" }
	| { why: "output-moved"; payloads: string[] }
	| { why: "unreplayed" }
	| { why: Stay }
	| { why: "payload-fault"; fault: PayloadFault };

export type Why = Verdict["why"];

export const STAY_WHY: Record<Stay | "payload-fault", string> = {
	gone: "its guard is gone",
	"no-payloads": "it carries no payloads to replay",
	"no-anchor": "it records no anchor commit to replay against",
	"anchor-absent": "its anchor commit is not in this repository",
	"payload-fault": "a payload of its cannot be read",
};

export interface Plan {
	verdicts: Record<string, Verdict>;
	present: Record<string, ReplayRow>;
}

export function askReplays(rows: Record<string, AnchoredRow>): Plan {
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

export function firstFault({ verdicts }: Plan): PayloadFault | null {
	for (const verdict of Object.values(verdicts))
		if (verdict.why === "payload-fault") return verdict.fault;
	return null;
}

export function dropAbsent(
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

export interface Settled {
	verdicts: Record<string, Verdict>;
	passed: InstanceType<typeof CeilingPassed> | null;
}

export function unreplayed(
	{ verdicts, present }: Plan,
	passed: InstanceType<typeof CeilingPassed> | null,
): Settled {
	const left: Record<string, Verdict> = {};
	for (const rel of Object.keys(present)) left[rel] = { why: "unreplayed" };
	return { verdicts: { ...verdicts, ...left }, passed };
}

function settledVerdict(names: string[] | undefined, cut: boolean): Verdict {
	if (names) return { why: "output-moved", payloads: names };
	return cut ? { why: "unreplayed" } : { why: "unchanged" };
}

export function settlePlan(
	root: string,
	at: { sha: string; rev: string },
	plan: Plan,
	{ ceiling }: { ceiling: GitCeiling },
): Settled {
	const {
		moved,
		unreplayed: cut,
		passed,
	} = replayLib().replaySettled(root, at, plan.present, { ceiling });
	const verdicts = { ...plan.verdicts };
	for (const rel of Object.keys(plan.present))
		verdicts[rel] = settledVerdict(moved[rel], cut.includes(rel));
	return { verdicts, passed };
}

export function replayVerdicts(
	root: string,
	at: { sha: string; rev: string },
	rows: Record<string, AnchoredRow>,
	{ ceiling }: { ceiling: GitCeiling },
): Settled {
	const asked = askReplays(rows);
	let plan: Plan;
	try {
		plan = dropAbsent(root, asked, ceiling);
	} catch (e) {
		if (!(e instanceof CeilingPassed)) throw e;
		return unreplayed(asked, e);
	}
	return settlePlan(root, at, plan, { ceiling });
}
