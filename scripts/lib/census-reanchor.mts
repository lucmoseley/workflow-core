import type { Snapshot } from "./census-digest.js";
import {
	digestAt,
	ownDigestAt,
	prefetchReach,
	readSnapshot,
} from "./census-digest.js";
import type { MovedPayload } from "./census-replay.mts";
import type { Verdict, Why } from "./census-row.mts";
import { isExpired, ownMovedAt, replayVerdicts } from "./census-row.mts";
import { SHORT_SHA } from "./git.js";
import type { GitCeiling } from "./git-ceiling.js";

interface Row {
	digest: string;
	ownDigest?: string;
	anchoredAt?: string;
	source?: string;
	payloads?: unknown;
}

export interface Stay<R extends Row> {
	rel: string;
	row: R;
	now: string | null;
	why: Exclude<Why, "unchanged" | "unreplayed" | "reworded">;
	payloads?: string[];
	moved?: MovedPayload[];
	fault?: string;
}

type Mark = "replay" | "reworded";

const MARK_PART = /^(replay|reworded) @[0-9a-f]+$/;

// ruling:R7738-917
export function markSource(
	source: string | undefined,
	kind: Mark,
	sha: string,
): string {
	const kept = (source ?? "")
		.split("; ")
		.filter(
			(part) =>
				part !== "" && !(MARK_PART.test(part) && part.startsWith(`${kind} @`)),
		);
	return [...kept, `${kind} @${sha.slice(0, SHORT_SHA)}`].join("; ");
}

export const unmarkSource = (source: string | undefined): string | undefined =>
	source === undefined
		? undefined
		: source
				.split("; ")
				.filter((part) => !MARK_PART.test(part))
				.join("; ");

function readExpired<R extends Row>(tip: Snapshot, guards: Record<string, R>) {
	prefetchReach([[tip, Object.keys(guards)]]);
	const now: Record<string, string | null> = {};
	for (const [rel, row] of Object.entries(guards)) {
		const at = digestAt(tip, rel);
		if (isExpired(row, at)) now[rel] = at;
	}
	return now;
}

function stayOf<R extends Row>(
	rel: string,
	row: R,
	now: string | null,
	verdict: Verdict,
): Stay<R> | null {
	if (
		verdict.why === "unchanged" ||
		verdict.why === "unreplayed" ||
		verdict.why === "reworded"
	)
		return null;
	if (verdict.why === "outcome-moved" || verdict.why === "own-moved")
		return {
			rel,
			row,
			now,
			why: verdict.why,
			payloads: verdict.payloads,
			moved: verdict.moved,
		};
	if (verdict.why === "payload-fault")
		return { rel, row, now, why: verdict.why, fault: verdict.fault.message };
	return { rel, row, now, why: verdict.why };
}

function verdictsAt<R extends Row>(
	root: string,
	at: { sha: string; rev: string; tip: Snapshot },
	{
		guards,
		expired,
	}: { guards: Record<string, R>; expired: Record<string, string | null> },
	ceiling: GitCeiling,
): Record<string, Verdict> {
	const asked: Record<string, R> = {};
	const gone: Record<string, Verdict> = {};
	for (const [rel, now] of Object.entries(expired)) {
		const row = guards[rel];
		if (now === null) gone[rel] = { why: "gone" };
		else if (row) asked[rel] = row;
	}
	const { verdicts, passed } = replayVerdicts(root, at, asked, {
		ceiling,
		ownMoved: (rel) => ownMovedAt(at.tip, rel, guards[rel] ?? {}),
	});
	if (passed) throw passed;
	return { ...gone, ...verdicts };
}

const STAY_ORDER: Record<Stay<Row>["why"], number> = {
	gone: 0,
	"no-payloads": 0,
	"no-anchor": 0,
	"payload-fault": 0,
	"anchor-absent": 1,
	"outcome-moved": 2,
	"own-moved": 2,
};

function backfillOwn<R extends Row>(
	tip: Snapshot,
	guards: Record<string, R>,
	expired: Record<string, string | null>,
	next: Record<string, R>,
): string[] {
	const backfilled: string[] = [];
	for (const [rel, row] of Object.entries(guards)) {
		if (rel in expired || row.ownDigest !== undefined) continue;
		const own = ownDigestAt(tip, rel);
		if (own === null) continue;
		next[rel] = { ...row, ownDigest: own };
		backfilled.push(rel);
	}
	return backfilled;
}

const MARK_OF: Partial<Record<Why, Mark>> = {
	unchanged: "replay",
	reworded: "reworded",
};

function reanchorOne<R extends Row>(
	tip: Snapshot,
	{ rel, row, now }: { rel: string; row: R; now: string | null },
	verdict: Verdict,
): R | null {
	const mark = MARK_OF[verdict.why];
	if (now === null || !mark || tip.commit === null) return null;
	const own = ownDigestAt(tip, rel);
	if (own === null) return null;
	return {
		...row,
		digest: now,
		ownDigest: own,
		anchoredAt: tip.commit,
		source: markSource(row.source, mark, tip.commit),
	};
}

export function reanchorReplayed<R extends Row>(
	root: string,
	guards: Record<string, R>,
	{ ceiling }: { ceiling: GitCeiling },
): {
	sha: string;
	guards: Record<string, R>;
	reanchored: string[];
	reworded: string[];
	backfilled: string[];
	stays: Stay<R>[];
} {
	const tip = readSnapshot(root, "HEAD", { ceiling, disk: false });
	if (tip.commit === null) throw new Error(`${root} has no HEAD commit`);
	const sha = tip.commit;
	const expired = readExpired(tip, guards);
	const verdicts = verdictsAt(
		root,
		{ sha, rev: sha.slice(0, SHORT_SHA), tip },
		{ guards, expired },
		ceiling,
	);
	const next = { ...guards };
	const reanchored: string[] = [];
	const reworded: string[] = [];
	const stays: Stay<R>[] = [];
	const backfilled = backfillOwn(tip, guards, expired, next);
	for (const [rel, now] of Object.entries(expired)) {
		const row = guards[rel];
		const verdict = verdicts[rel];
		if (!row || !verdict) continue;
		const moved = reanchorOne(tip, { rel, row, now }, verdict);
		if (moved) {
			next[rel] = moved;
			(verdict.why === "reworded" ? reworded : reanchored).push(rel);
		} else {
			const stay = stayOf(rel, row, now, verdict);
			if (stay) stays.push(stay);
		}
	}
	stays.sort((a, b) => STAY_ORDER[a.why] - STAY_ORDER[b.why]);
	return { sha, guards: next, reanchored, reworded, backfilled, stays };
}
