import { gitOutcome } from "./git.js";
import { readBlobText } from "./git-blob-text.mts";
import { parseJsonl } from "./jsonl.js";
import { byId, type Entry, isDraftEntry, type Register } from "./rulings.mts";
import { parseMintedId, REGISTER_REL } from "./rulings-paths.mts";
import { type Draft, isSameList } from "./rulings-write.mts";

type Row = Record<string, unknown>;

const isEntry = (row: Row): row is Row & Entry =>
	typeof row.id === "string" && isDraftEntry(row);

const entriesIn = (registerText: string): Entry[] =>
	parseJsonl(registerText).rows.filter(isEntry);

function gitOrThrow(args: string[], root: string): string {
	const r = gitOutcome(args, [], root);
	if (!r.ok) throw new Error(`git ${args[0]}: ${r.why}`);
	return r.out;
}

export const hasUncommitted = (
	root: string,
	paths: readonly string[],
): boolean =>
	gitOrThrow(
		["status", "--porcelain", "--untracked-files=all", "--", ...paths],
		root,
	) !== "";

export const readCommittedEntries = (root: string): Entry[] =>
	entriesIn(readBlobText("HEAD", REGISTER_REL, root));

export interface AppliedChange {
	ids: readonly string[];
	field: "governs" | "keys";
	isApplied: (entry: Entry) => boolean;
}

export function isChangeUncommitted(
	root: string,
	reg: Register,
	{ ids, field, isApplied }: AppliedChange,
): boolean {
	const entries = ids.flatMap((id) => byId(reg, id) ?? []);
	if (reg.faults.length > 0 || entries.length < ids.length) return false;
	if (!entries.every(isApplied)) return false;
	const committed = new Map(readCommittedEntries(root).map((e) => [e.id, e]));
	return entries.some(
		(e) => !isSameList(committed.get(e.id)?.[field], e[field]),
	);
}

function readDeletedEntry(root: string, id: string): Entry | undefined {
	const deletedBy = gitOrThrow(
		["log", "-1", "--format=%H", `-S"id":"${id}"`, "--", REGISTER_REL],
		root,
	).trim();
	if (!deletedBy) return undefined;
	return entriesIn(readBlobText(`${deletedBy}^`, REGISTER_REL, root)).find(
		(e) => e.id === id,
	);
}

export function readRetiredEntries(
	root: string,
	ids: readonly string[],
): Map<string, Entry | undefined> {
	const committed = new Map(readCommittedEntries(root).map((e) => [e.id, e]));
	return new Map(
		ids.map((id) => [id, committed.get(id) ?? readDeletedEntry(root, id)]),
	);
}

const isMintedOn = (id: string, issue: number) =>
	parseMintedId(id)?.issue === String(issue);

export const findRecorded = (
	reg: Register,
	issue: number,
	draft: Pick<Draft, "source" | "statement">,
): Entry | undefined =>
	reg.entries.find(
		(e) =>
			isMintedOn(e.id, issue) &&
			e.source === draft.source &&
			e.statement === draft.statement,
	);

export function readUncommittedEntries(
	root: string,
	reg: Register,
	issue: number,
): Entry[] {
	const committed = new Set(readCommittedEntries(root).map((e) => e.id));
	return reg.entries.filter(
		(e) => isMintedOn(e.id, issue) && !committed.has(e.id),
	);
}

const listed = (values: readonly string[]) => values.join(", ") || "nothing";

const isSameSet = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((v) => b.includes(v));

export function rerunFaults(
	entry: Entry,
	given: Omit<Draft, "source" | "statement" | "date">,
): string[] {
	const fields: [string, readonly string[], readonly string[]][] = [
		["--words", [given.wordsKind], [entry.wordsKind]],
		["--pick", given.pick ? [given.pick] : [], entry.pick ? [entry.pick] : []],
		["--accepts", given.accepts ?? [], entry.accepts ?? []],
		["--keys", given.keys, entry.keys],
		["--governs", given.governs, entry.governs],
	];
	const faults = fields.flatMap(([flag, now, held]) =>
		isSameSet(now, held)
			? []
			: [
					`${entry.id} records this statement from this source already, with ${flag} ${listed(held)}, not ${listed(now)}`,
				],
	);
	const unnamed = (given.supersedes ?? []).filter(
		(id) => !entry.supersedes?.includes(id),
	);
	return unnamed.length > 0
		? [
				...faults,
				`${entry.id} records this statement from this source already, and does not name ${listed(unnamed)}: add with --add-to ${entry.id}`,
			]
		: faults;
}
