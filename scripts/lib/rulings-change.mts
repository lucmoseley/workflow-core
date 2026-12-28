import { byId, type Register } from "./rulings.mts";
import { entryIds, type Flags, flagText } from "./rulings-cli.mts";
import type { Lists } from "./rulings-write.mts";

interface ModeFlags {
	mode: string;
	takes: readonly string[];
}

export function readChangedIds(
	flags: Flags,
	lists: Lists,
	{ mode, takes }: ModeFlags,
	faults: string[],
): string[] {
	const extra = Object.keys({ ...flags, ...lists }).filter(
		(f) => f !== mode && !takes.includes(f),
	);
	if (extra.length > 0)
		faults.push(`${mode} does not take ${extra.join(", ")}`);
	const ids = entryIds(flags, mode, faults);
	if (!flagText(flags, mode)) faults.push(`${mode} names no entry id`);
	return ids;
}

export const listed = (lists: Lists, flag: string): string[] =>
	(lists[flag] ?? []).map((v) => v.trim()).filter(Boolean);

export const twiceFaults = (named: readonly string[]): string[] =>
	[...new Set(named.filter((n, i) => named.indexOf(n) !== i))].map(
		(n) => `${n} is named twice in one change`,
	);

export const absentFaults = (reg: Register, ids: readonly string[]) =>
	ids
		.filter((id) => !byId(reg, id))
		.map((id) => `${id} is not an entry in force`);

export function nameEntries(ids: readonly string[]): string {
	const more = ids.length - 1;
	if (more === 0) return `${ids[0]}`;
	return `${ids[0]} and ${more} more ${more === 1 ? "entry" : "entries"}`;
}
