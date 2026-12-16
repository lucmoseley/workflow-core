import type { Snapshot } from "./census-digest.js";
import { digestAt, prefetchReach, readSnapshot } from "./census-digest.js";
import type { Verdict, Why } from "./census-row.mts";
import { isExpired, replayVerdicts } from "./census-row.mts";
import { SHORT_SHA } from "./git.js";
import type { GitCeiling } from "./git-ceiling.js";

interface Row {
	digest: string;
	anchoredAt?: string;
	source?: string;
	payloads?: unknown;
}

export interface Stay<R extends Row> {
	rel: string;
	row: R;
	now: string | null;
	why: Exclude<Why, "unchanged" | "unreplayed">;
	payloads?: string[];
	fault?: string;
}

const REPLAY_MARK = /(?:^|; )replay @[0-9a-f]+$/;

function markReplaySource(source: string | undefined, sha: string): string {
	const kept = (source ?? "").replace(REPLAY_MARK, "");
	const mark = `replay @${sha.slice(0, SHORT_SHA)}`;
	return kept === "" ? mark : `${kept}; ${mark}`;
}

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
	if (verdict.why === "unchanged" || verdict.why === "unreplayed") return null;
	if (verdict.why === "output-moved")
		return { rel, row, now, why: verdict.why, payloads: verdict.payloads };
	if (verdict.why === "payload-fault")
		return { rel, row, now, why: verdict.why, fault: verdict.fault.message };
	return { rel, row, now, why: verdict.why };
}

function verdictsAt<R extends Row>(
	root: string,
	at: { sha: string; rev: string },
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
	const { verdicts, passed } = replayVerdicts(root, at, asked, { ceiling });
	if (passed) throw passed;
	return { ...gone, ...verdicts };
}

const STAY_ORDER: Record<Stay<Row>["why"], number> = {
	gone: 0,
	"no-payloads": 0,
	"no-anchor": 0,
	"payload-fault": 0,
	"anchor-absent": 1,
	"output-moved": 2,
};

export function reanchorReplayed<R extends Row>(
	root: string,
	guards: Record<string, R>,
	{ ceiling }: { ceiling: GitCeiling },
): {
	sha: string;
	guards: Record<string, R>;
	reanchored: string[];
	stays: Stay<R>[];
} {
	const tip = readSnapshot(root, "HEAD", { ceiling, disk: false });
	if (tip.commit === null) throw new Error(`${root} has no HEAD commit`);
	const sha = tip.commit;
	const expired = readExpired(tip, guards);
	const verdicts = verdictsAt(
		root,
		{ sha, rev: sha.slice(0, SHORT_SHA) },
		{ guards, expired },
		ceiling,
	);
	const next = { ...guards };
	const reanchored: string[] = [];
	const stays: Stay<R>[] = [];
	for (const [rel, now] of Object.entries(expired)) {
		const row = guards[rel];
		const verdict = verdicts[rel];
		if (!row || !verdict) continue;
		if (now !== null && verdict.why === "unchanged") {
			next[rel] = {
				...row,
				digest: now,
				anchoredAt: sha,
				source: markReplaySource(row.source, sha),
			};
			reanchored.push(rel);
		} else {
			const stay = stayOf(rel, row, now, verdict);
			if (stay) stays.push(stay);
		}
	}
	stays.sort((a, b) => STAY_ORDER[a.why] - STAY_ORDER[b.why]);
	return { sha, guards: next, reanchored, stays };
}
