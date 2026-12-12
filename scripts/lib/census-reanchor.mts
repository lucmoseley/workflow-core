import type { Snapshot } from "./census-digest.js";
import { digestAt, prefetchReach, readSnapshot } from "./census-digest.js";
import type { ReplayRow } from "./census-replay.mts";
import {
	PayloadFault,
	replayMoved,
	replayRowOf,
	splitPresent,
} from "./census-replay.mts";
import { SHORT_SHA } from "./git.js";
import type { GitCeiling } from "./git-ceiling.js";

interface Row {
	digest: string;
	anchoredAt?: string;
	source?: string;
	payloads?: unknown;
}

type Why =
	| "gone"
	| "no-payloads"
	| "no-anchor"
	| "anchor-absent"
	| "payload-fault"
	| "output-moved";

export interface Stay<R extends Row> {
	rel: string;
	row: R;
	now: string | null;
	why: Why;
	payloads?: string[];
	fault?: string;
}

export const STAY_WHY: Record<Exclude<Why, "output-moved">, string> = {
	gone: "its guard is gone",
	"no-payloads": "it carries no payloads to replay",
	"no-anchor": "it records no anchor commit to replay against",
	"anchor-absent": "its anchor commit is not in this repository",
	"payload-fault": "a payload of its cannot be read",
};

const REPLAY_MARK = /(?:^|; )replay @[0-9a-f]+$/;

function markReplaySource(source: string | undefined, sha: string): string {
	const kept = (source ?? "").replace(REPLAY_MARK, "");
	const mark = `replay @${sha.slice(0, SHORT_SHA)}`;
	return kept === "" ? mark : `${kept}; ${mark}`;
}

interface Candidate<R extends Row> extends ReplayRow {
	row: R;
	now: string;
}

function classifyRow<R extends Row>(
	rel: string,
	row: R,
	now: string | null,
): Stay<R> | Candidate<R> {
	if (now === null) return { rel, row, now, why: "gone" };
	let replay: ReplayRow | null;
	try {
		replay = replayRowOf(rel, row);
	} catch (e) {
		if (!(e instanceof PayloadFault)) throw e;
		return { rel, row, now, why: "payload-fault", fault: e.message };
	}
	if (replay) return { ...replay, row, now };
	return { rel, row, now, why: row.anchoredAt ? "no-payloads" : "no-anchor" };
}

function classifyExpired<R extends Row>(
	tip: Snapshot,
	guards: Record<string, R>,
) {
	prefetchReach([[tip, Object.keys(guards)]]);
	const stays: Stay<R>[] = [];
	const replay: Record<string, Candidate<R>> = {};
	for (const [rel, row] of Object.entries(guards)) {
		const now = digestAt(tip, rel);
		if (now === row.digest) continue;
		const classified = classifyRow(rel, row, now);
		if ("why" in classified) stays.push(classified);
		else replay[rel] = classified;
	}
	return { stays, replay };
}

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
	const { stays, replay } = classifyExpired(tip, guards);
	const { present, absent } = splitPresent(root, replay, ceiling);
	for (const [rel, { row, now }] of Object.entries(absent))
		stays.push({ rel, row, now, why: "anchor-absent" });
	const moved = replayMoved(
		root,
		{ sha, rev: sha.slice(0, SHORT_SHA) },
		present,
		{ ceiling },
	);
	const next = { ...guards };
	const reanchored: string[] = [];
	for (const [rel, { row, now }] of Object.entries(present)) {
		const names = moved[rel];
		if (names) {
			stays.push({ rel, row, now, why: "output-moved", payloads: names });
			continue;
		}
		next[rel] = {
			...row,
			digest: now,
			anchoredAt: sha,
			source: markReplaySource(row.source, sha),
		};
		reanchored.push(rel);
	}
	return { sha, guards: next, reanchored, stays };
}
