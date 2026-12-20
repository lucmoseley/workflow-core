import { createRequire } from "node:module";
import type { Snapshot } from "./census-digest.js";
import {
	digestAt,
	entriesIn,
	ownDigestAt,
	prefetchReach,
	readersAt,
	readSnapshot,
} from "./census-digest.js";
import type { PayloadFault } from "./census-replay.mts";
import type {
	MeasuredRow,
	MovedWhy,
	RowMove,
	SettledVerdicts,
	Verdict,
} from "./census-row.mts";
import {
	classifyTouchedRow,
	isExpired,
	isMoved,
	isOwedWhy,
	isReanchoredWhy,
	isReplayAsked,
	isUnchecked,
	replayFromAnchor,
	replayVerdicts,
	tipOf,
} from "./census-row.mts";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed } from "./git-ceiling.js";

const require = createRequire(import.meta.url);
// #6526
const replayLib = (): typeof import("./census-replay.mts") =>
	require("./census-replay.mts");

export interface Census<R extends MeasuredRow> {
	guards: Record<string, R>;
	reads: Iterable<string>;
}

interface Commit {
	rev: string;
	files: Iterable<string>;
	parents: string[] | undefined;
}

interface Sides {
	readonly before: Snapshot;
	readonly after: Snapshot;
}

export interface CommitReach extends Sides {
	rev: string;
	rels: string[];
	through: Map<string, string[]>;
	throughUnhashed: Map<string, string[]>;
	readonly otherParents: Snapshot[];
	built: () => boolean;
	liveReads: () => string[] | null;
}

type SoundRow<R extends MeasuredRow> = {
	rel: string;
	anchor: R;
	was: string | null;
	now: string | null;
	staleBefore: boolean;
} & RowMove;

interface FaultMove {
	move: "fault";
	fault: PayloadFault;
}

export type CommitRow<R extends MeasuredRow> =
	| SoundRow<R>
	| (Omit<SoundRow<R>, "move"> & FaultMove);

function once<T>(read: () => T): () => T {
	let held: { value: T } | undefined;
	return () => {
		held ??= { value: read() };
		return held.value;
	};
}

function readParents(root: string, rev: string, ceiling: GitCeiling): string[] {
	return String(
		ceiling.git(
			["-C", root, "rev-parse", `${rev}^@`],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
			`git rev-parse ${rev}^@`,
		),
	)
		.split("\n")
		.filter(Boolean);
}

export function readReach(
	root: string,
	{ rev, files, parents }: Commit,
	{ guards, reads }: Census<MeasuredRow>,
	ceiling: GitCeiling,
): CommitReach {
	const before = once(() =>
		readSnapshot(root, `${rev}^`, { ceiling, disk: false }),
	);
	const after = once(() => readSnapshot(root, rev, { ceiling }));
	const others = once(() =>
		(parents ?? readParents(root, rev, ceiling))
			.slice(1)
			.map((sha) => readSnapshot(root, sha, { ceiling, disk: false })),
	);
	const anchored = Object.keys(guards);
	const { readersOf, built, liveReads } = readersAt(after, anchored, {
		entriesOf: entriesIn(guards),
		reads,
		priorOf: before,
	});
	const through = new Map<string, string[]>();
	const throughUnhashed = new Map<string, string[]>();
	const add = (to: Map<string, string[]>, rel: string, file: string) =>
		to.set(rel, [...(to.get(rel) ?? []), file]);
	for (const file of files)
		for (const { rel, unhashed } of readersOf(file)) {
			add(through, rel, file);
			if (unhashed) add(throughUnhashed, rel, file);
		}
	return {
		rev,
		rels: anchored.filter((rel) => through.has(rel)),
		through,
		throughUnhashed,
		built,
		liveReads,
		get before() {
			return before();
		},
		get after() {
			return after();
		},
		get otherParents() {
			return others();
		},
	};
}

export function prefetchCommits(
	reaches: CommitReach[],
	also: [Snapshot, string[]][] = [],
): void {
	const reads = reaches
		.filter(({ rels }) => rels.length > 0)
		.flatMap(({ after, before, otherParents, rels }) =>
			[after, before, ...otherParents].map((snap): [Snapshot, string[]] => [
				snap,
				rels,
			]),
		);
	if (reads.length > 0) prefetchReach([...reads, ...also]);
}

const hasMovedOnOtherParent = (
	rel: string,
	was: string | null,
	{ after, otherParents, throughUnhashed }: CommitReach,
) =>
	otherParents.some(
		(other) =>
			digestAt(other, rel) !== was ||
			(throughUnhashed.get(rel) ?? []).some((file) => {
				const blob = after.tree?.get(file);
				return blob !== undefined && blob === other.tree?.get(file);
			}),
	);

function moveOf(
	rel: string,
	at: { was: string | null; now: string | null; unhashed: boolean },
	payloads: unknown,
): RowMove | FaultMove {
	try {
		return classifyTouchedRow(rel, at, payloads);
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault)) throw e;
		return { move: "fault", fault: e };
	}
}

export function* classifyReach<R extends MeasuredRow>(
	reach: CommitReach,
	guards: Record<string, R>,
): Generator<CommitRow<R>> {
	const { before, after, otherParents } = reach;
	for (const rel of reach.rels) {
		const anchor = guards[rel];
		if (anchor === undefined) continue;
		const isGone = after.tree?.has(rel) === false;
		const now = isGone ? null : digestAt(after, rel);
		const was = digestAt(before, rel);
		const unhashed = reach.throughUnhashed.has(rel);
		yield {
			rel,
			anchor,
			was,
			now,
			...moveOf(rel, { was, now, unhashed }, anchor.payloads),
			staleBefore:
				otherParents.length > 0 &&
				((was !== null && isExpired(anchor, was)) ||
					hasMovedOnOtherParent(rel, was, reach)),
		};
	}
}

const soundRows = <R extends MeasuredRow>(
	rows: CommitRow<R>[],
): SoundRow<R>[] =>
	rows.map((row) => {
		if (row.move === "fault") throw row.fault;
		return row;
	});

function replayFromParent(
	root: string,
	{ before, after }: Sides,
	rows: Record<string, MeasuredRow>,
	opts: { ceiling: GitCeiling; passed?: SettledVerdicts["passed"] },
): SettledVerdicts {
	const anchoredAt = before.commit ?? undefined;
	return replayVerdicts(
		root,
		tipOf({ tip: after }),
		Object.fromEntries(
			Object.entries(rows).map(([rel, { payloads }]) => [
				rel,
				{ anchoredAt, payloads },
			]),
		),
		{ ...opts, ownMoved: () => false },
	);
}

const rowsOf = <R extends MeasuredRow>(rows: CommitRow<R>[]) =>
	Object.fromEntries(rows.map(({ rel, anchor }) => [rel, anchor]));

export function settleQuietMoves(
	root: string,
	sides: Sides,
	rows: CommitRow<MeasuredRow>[],
	ceiling: GitCeiling,
): Record<string, Verdict> {
	const sound = soundRows(rows);
	const asked = rowsOf(sound.filter(({ move }) => move === "replay"));
	const { verdicts, passed } = replayFromParent(root, sides, asked, {
		ceiling,
	});
	if (passed) throw passed;
	const unchecked = sound
		.filter(({ move }) => move === "unchecked")
		.map(({ rel }): [string, Verdict] => [rel, { why: "no-payloads" }]);
	return { ...verdicts, ...Object.fromEntries(unchecked) };
}

interface KeptRows {
	rels: Set<string>;
	passed: SettledVerdicts["passed"];
}

const noRows = (): KeptRows => ({ rels: new Set(), passed: null });

function orNoRowsOnFault(read: () => KeptRows): KeptRows {
	try {
		return read();
	} catch (e) {
		if (!(e instanceof replayLib().PayloadFault)) throw e;
		return noRows();
	}
}

export function readMovedNone(
	root: string,
	sides: Sides,
	rows: Record<string, MeasuredRow>,
	opts: { ceiling: GitCeiling; passed?: SettledVerdicts["passed"] },
): KeptRows {
	const { before, after } = sides;
	const ownStill = Object.fromEntries(
		Object.entries(rows).filter(
			([rel]) => ownDigestAt(before, rel) === ownDigestAt(after, rel),
		),
	);
	return orNoRowsOnFault(() => {
		const { verdicts, passed } = replayFromParent(root, sides, ownStill, opts);
		const rels = Object.keys(ownStill).filter((rel) =>
			isReanchoredWhy(verdicts[rel]?.why),
		);
		return { rels: new Set(rels), passed };
	});
}

// #8297
export function readLeftOwed(
	root: string,
	sides: Sides,
	rows: Record<string, MeasuredRow>,
	ceiling: GitCeiling,
): KeptRows {
	const { before, after } = sides;
	const stale = Object.fromEntries(
		Object.entries(rows).filter(([rel, row]) => {
			const was = digestAt(before, rel);
			return (
				was !== null &&
				isExpired(row, was) &&
				ownDigestAt(before, rel) === ownDigestAt(after, rel)
			);
		}),
	);
	if (Object.keys(stale).length === 0) return noRows();
	return orNoRowsOnFault(() => {
		const then = replayFromAnchor(root, { tip: before }, stale, { ceiling });
		const owed = Object.entries(stale).filter(([rel]) =>
			isOwedWhy(then.verdicts[rel]?.why),
		);
		return readMovedNone(root, sides, Object.fromEntries(owed), {
			ceiling,
			passed: then.passed,
		});
	});
}

export type MovedVerdict = Extract<Verdict, { why: MovedWhy }>;

interface ReadRows<R extends MeasuredRow> {
	rows: CommitRow<R>[];
	liveReads: string[] | null;
	passed: SettledVerdicts["passed"];
}

// #7886
function readRowsUntilPassed<R extends MeasuredRow>(
	reach: CommitReach,
	guards: Record<string, R>,
): ReadRows<R> {
	const rows: CommitRow<R>[] = [];
	try {
		prefetchCommits([reach]);
		if (reach.rels.length > 0)
			for (const row of classifyReach(reach, guards)) rows.push(row);
		return { rows, liveReads: reach.liveReads(), passed: null };
	} catch (e) {
		if (!(e instanceof CeilingPassed)) throw e;
		return { rows, liveReads: null, passed: e };
	}
}

function settleRows(
	root: string,
	reach: CommitReach,
	{
		rows,
		passed,
	}: { rows: SoundRow<MeasuredRow>[]; passed: SettledVerdicts["passed"] },
	ceiling: GitCeiling,
): SettledVerdicts & { leftOwed: Set<string> } {
	const asked = rows.filter(({ move, now, anchor }) =>
		isReplayAsked(move, now, anchor),
	);
	if (asked.length === 0) return { verdicts: {}, passed, leftOwed: new Set() };
	const settled = replayFromAnchor(
		root,
		{ tip: reach.after, rev: reach.rev },
		rowsOf(asked),
		{ ceiling, passed, refuseFault: true },
	);
	if (settled.passed !== null || reach.otherParents.length > 0)
		return { ...settled, leftOwed: new Set() };
	const left = readLeftOwed(
		root,
		reach,
		rowsOf(asked.filter(({ rel }) => isOwedWhy(settled.verdicts[rel]?.why))),
		ceiling,
	);
	return {
		verdicts: settled.verdicts,
		passed: left.passed,
		leftOwed: left.rels,
	};
}

const relsOf = (rows: CommitRow<MeasuredRow>[]) => rows.map(({ rel }) => rel);

// ruling:R8299-1
export function readCommitOwes<R extends MeasuredRow>(
	root: string,
	commit: Commit,
	census: Census<R>,
	ceiling: GitCeiling,
) {
	const reach = readReach(root, commit, census, ceiling);
	const read = readRowsUntilPassed(reach, census.guards);
	const rows = soundRows(read.rows);
	const { verdicts, passed, leftOwed } = settleRows(
		root,
		reach,
		{ rows, passed: read.passed },
		ceiling,
	);
	const classified = new Set(relsOf(rows));
	const whyOf = ({ rel }: CommitRow<R>) => verdicts[rel]?.why;
	const movedOf = (of: CommitRow<R>[], keep: (why: MovedWhy) => boolean) => {
		const moved: Record<string, MovedVerdict> = {};
		for (const { rel } of of) {
			const verdict = verdicts[rel];
			if (isMoved(verdict) && keep(verdict.why)) moved[rel] = verdict;
		}
		return moved;
	};
	const digestMoved = rows.filter(({ move }) => move === "moved");
	const quiet = rows.filter(({ move }) => move === "replay");
	const expired = digestMoved.filter((r) => !isReanchoredWhy(whyOf(r)));
	const isOwedHere = (r: CommitRow<R>) =>
		r.now === null || !(r.staleBefore || leftOwed.has(r.rel));
	const quietOwed = quiet.filter((r) => isOwedWhy(whyOf(r)));
	return {
		through: reach.through,
		throughUnhashed: reach.throughUnhashed,
		liveReads: read.liveReads,
		readsUnchecked: read.passed !== null && reach.built(),
		unclassified: reach.rels.filter((rel) => !classified.has(rel)),
		guards: rowsOf(expired.filter(isOwedHere)),
		before: Object.fromEntries(rows.map(({ rel, was }) => [rel, was])),
		digests: Object.fromEntries(digestMoved.map(({ rel, now }) => [rel, now])),
		moved: movedOf(quietOwed.filter(isOwedHere), isOwedWhy),
		recheckMoved: movedOf(digestMoved, isOwedWhy),
		staleBefore: relsOf(
			[...expired, ...quietOwed].filter((r) => !isOwedHere(r)),
		),
		isMerge: rows.length > 0 && reach.otherParents.length > 0,
		reworded: movedOf([...digestMoved, ...quiet], (why) => why === "reworded"),
		replayed: relsOf(digestMoved.filter((r) => whyOf(r) === "unchanged")),
		unreplayed: relsOf(quiet.filter((r) => whyOf(r) === "unreplayed")),
		unchecked: relsOf(
			rows.filter(
				(r) =>
					r.move === "unchecked" ||
					(r.move === "replay" && isUnchecked(whyOf(r))),
			),
		),
		passed,
	};
}
