import { createRequire } from "node:module";
import type { Snapshot } from "./census-digest.js";
import {
	committedOnly,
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
	Why,
} from "./census-row.mts";
import {
	classifyTouchedRow,
	isExpired,
	isMoved,
	isOwedWhy,
	isReanchoredWhy,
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
	const { readersOf, built, liveReads } = readersAt(
		() => committedOnly(after()),
		anchored,
		{
			entriesOf: entriesIn(guards),
			reads,
			priorOf: before,
		},
	);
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
	{ was, now }: { was: string | null; now: string | null },
	{ after, otherParents, throughUnhashed }: CommitReach,
) =>
	otherParents.some(
		(other) =>
			(was !== now && digestAt(other, rel) !== was) ||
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
				now !== null &&
				otherParents.length > 0 &&
				((was !== now && was !== null && isExpired(anchor, was)) ||
					hasMovedOnOtherParent(rel, { was, now }, reach)),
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

function readMovedNone(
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
function readLeftOwed(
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

interface ClassifiedRows<R extends MeasuredRow> {
	rows: CommitRow<R>[];
	passed: SettledVerdicts["passed"];
}

interface ReadRows<R extends MeasuredRow> extends ClassifiedRows<R> {
	liveReads: string[] | null;
}

interface SettledRows extends SettledVerdicts {
	owed: Set<string>;
	staleBefore: string[];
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

const relsOf = (rows: CommitRow<MeasuredRow>[]) => rows.map(({ rel }) => rel);

const isDue = ({ move }: CommitRow<MeasuredRow>, why: Why | undefined) =>
	move === "moved" ? !isReanchoredWhy(why) : isOwedWhy(why) || isUnchecked(why);

export function settleRows<R extends MeasuredRow>(
	root: string,
	reach: CommitReach,
	{ rows, passed }: ClassifiedRows<R>,
	ceiling: GitCeiling,
): SettledRows {
	if (rows.length === 0)
		return { verdicts: {}, passed, owed: new Set(), staleBefore: [] };
	const sound = soundRows(rows);
	const changed = replayFromAnchor(
		root,
		{ tip: reach.after, rev: reach.rev },
		rowsOf(
			sound.filter(
				({ move, now, anchor }) =>
					move === "moved" && now !== null && isExpired(anchor, now),
			),
		),
		{ ceiling, passed, refuseFault: true },
	);
	const left =
		changed.passed !== null || reach.otherParents.length > 0
			? { rels: new Set<string>(), passed: changed.passed }
			: readLeftOwed(
					root,
					reach,
					rowsOf(
						sound.filter(({ rel }) => isOwedWhy(changed.verdicts[rel]?.why)),
					),
					ceiling,
				);
	const quiet = replayFromParent(
		root,
		reach,
		rowsOf(sound.filter(({ move }) => move === "replay")),
		{ ceiling, passed: left.passed },
	);
	const verdicts: Record<string, Verdict> = {
		...changed.verdicts,
		...quiet.verdicts,
	};
	for (const { rel, move } of sound)
		if (move === "unchecked") verdicts[rel] = { why: "no-payloads" };
	const due = sound.filter((row) => isDue(row, verdicts[row.rel]?.why));
	const isStale = ({ rel, staleBefore }: CommitRow<R>) =>
		staleBefore || left.rels.has(rel);
	return {
		verdicts,
		passed: quiet.passed,
		owed: new Set(relsOf(due.filter((row) => !isStale(row)))),
		staleBefore: relsOf(due.filter(isStale)),
	};
}

// ruling:R8299-1
export function readCommitOwes<R extends MeasuredRow>(
	root: string,
	commit: Commit,
	census: Census<R>,
	ceiling: GitCeiling,
) {
	const reach = readReach(root, commit, census, ceiling);
	const read = readRowsUntilPassed(reach, census.guards);
	const { rows } = read;
	const { verdicts, passed, owed, staleBefore } = settleRows(
		root,
		reach,
		read,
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
	const owedHere = rows.filter(({ rel }) => owed.has(rel));
	return {
		through: reach.through,
		throughUnhashed: reach.throughUnhashed,
		liveReads: read.liveReads,
		readsUnchecked: read.passed !== null && reach.built(),
		unclassified: reach.rels.filter((rel) => !classified.has(rel)),
		guards: rowsOf(owedHere.filter(({ move }) => move === "moved")),
		before: Object.fromEntries(rows.map(({ rel, was }) => [rel, was])),
		digests: Object.fromEntries(digestMoved.map(({ rel, now }) => [rel, now])),
		moved: movedOf(
			owedHere.filter(({ move }) => move === "replay"),
			isOwedWhy,
		),
		recheckMoved: movedOf(digestMoved, isOwedWhy),
		staleBefore,
		isMerge: rows.length > 0 && reach.otherParents.length > 0,
		reworded: movedOf([...digestMoved, ...quiet], (why) => why === "reworded"),
		replayed: relsOf(digestMoved.filter((r) => whyOf(r) === "unchanged")),
		unreplayed: relsOf(quiet.filter((r) => whyOf(r) === "unreplayed")),
		unchecked: relsOf(
			owedHere.filter((r) => r.move !== "moved" && isUnchecked(whyOf(r))),
		),
		passed,
	};
}
