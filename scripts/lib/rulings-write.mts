import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { parseJsonl } from "./jsonl.js";
import {
	byId,
	type Entry,
	isReachable,
	parseRegister,
	type Register,
} from "./rulings.mts";
import {
	KEYS_REL,
	mintedId,
	PAID_REL,
	REGISTER_REL,
	RETIRED_REL,
} from "./rulings-paths.mts";
import { readRepoText } from "./rulings-regovern.mts";
import {
	parseRetired,
	type Retired,
	raiseMarks,
	retireVanished,
} from "./rulings-retired.mts";

type Retirement = "superseded" | "reversed";

export type Draft = Omit<Entry, "id">;

interface Retire {
	ids: string[];
	as: Retirement;
	byFounder: () => boolean;
	isDelegated: (id: string) => boolean;
}

export interface Addition extends Retire {
	addTo: string;
	recordedAt: ReadonlyMap<string, string>;
}

export interface Plan {
	drafts?: Draft[];
	newKeys?: Record<string, string[]>;
	retire?: Retire;
	watermark?: { issues?: string | null };
}

export type Reserve = (next: number, count: number) => number;

export const NO_RESERVE: Reserve = (next) => next;

export interface Texts {
	register: string;
	keys: string;
	retired: string;
}

export interface Written {
	texts: Texts;
	ids: string[];
	retired: { old: Entry; successor: Entry; as: Retirement }[];
}

export function nextNumber(
	reg: Register,
	retired: Retired,
	issue: number,
): number {
	const named = reg.entries.flatMap((e) => [e.id, ...(e.supersedes ?? [])]);
	return (raiseMarks(retired, named)[String(issue)] ?? 0) + 1;
}

export function readTexts(root: string): Texts {
	const read = (rel: string) => readRepoText(root, rel) ?? "";
	return {
		register: read(REGISTER_REL),
		keys: read(KEYS_REL),
		retired: read(RETIRED_REL),
	};
}

export function writeTexts(root: string, texts: Texts): void {
	writeFileAtomic(path.join(root, KEYS_REL), texts.keys, { mkdir: true });
	if (texts.retired)
		writeFileAtomic(path.join(root, RETIRED_REL), texts.retired, {
			mkdir: true,
		});
	const register = path.join(root, REGISTER_REL);
	writeFileAtomic(register, texts.register, { mkdir: true }); // ruling:R8582-1
}

const REGISTER_PATHS = [REGISTER_REL, KEYS_REL];

export const writtenPaths = (texts: Texts): string[] =>
	texts.retired ? [...REGISTER_PATHS, RETIRED_REL] : REGISTER_PATHS;

interface Rewrite {
	changed: Entry[];
	retired: Written["retired"];
}

const newEntryFault = (id: string, { as }: Retire) =>
	`${id} is a binding ruling: only an answered round, owed in this session or linked in --source, or the founder's own message may ${as === "reversed" ? "reverse" : "supersede"} it. Judge by what he meant, whatever his wording: where a message of his this session changes the ruling, re-run with --words founder-prose --said "<that message, or a passage of it, word for word>"; where an answer already recorded ended it, add it to that answer with --add-to <its entry's id>`;

const additionFault = (id: string, { addTo }: Addition) =>
	`${id} is a binding ruling: only an answered round behind ${addTo}, or the founder's own message, may end it. No question paid in ${PAID_REL} names ${addTo}, and its source links no round he answered. Where a message of his this session ends ${id}, re-run with --said "<that message, or a passage of it, word for word>"`;

function retireFaults<R extends Retire>(
	reg: Register,
	retire: R,
	unbackedFault: (id: string, retire: R) => string,
): string[] {
	const isHeld = (id: string) => byId(reg, id) !== undefined;
	const isBacked = retire.ids.some(isHeld) && retire.byFounder();
	return retire.ids.flatMap((id) => {
		if (isHeld(id)) return isBacked ? [] : [unbackedFault(id, retire)];
		return retire.isDelegated(id)
			? []
			: [`${id} is neither in the register nor a delegated decision's id`];
	});
}

function orderFault(
	old: Entry,
	entry: Entry,
	recordedAt: Addition["recordedAt"],
): string | null {
	const late = `${old.id} (${old.date}) was recorded after ${entry.id} (${entry.date}), so that answer did not end it`;
	if (old.date !== entry.date) return old.date > entry.date ? late : null; // ruling:R8445-1
	const [oldAt, entryAt] = [recordedAt.get(old.id), recordedAt.get(entry.id)];
	if (oldAt && entryAt) return oldAt > entryAt ? late : null; // ruling:R8445-2
	return `${old.id} and ${entry.id} are both dated ${old.date}, and ${PAID_REL} does not time both, so nothing shows which came first: record what ended ${old.id} as an entry of its own, with --supersedes ${old.id}`;
}

function additionFaults(reg: Register, addition: Addition): string[] {
	const { ids, addTo } = addition;
	const entry = byId(reg, addTo);
	if (!entry) return [`${addTo} is not in force in the register`];
	const faults = ids.flatMap((id) => {
		if (id === addTo) return [`${id} cannot supersede itself`];
		if (entry.supersedes?.includes(id))
			return [`${addTo} names ${id} in supersedes already`];
		const old = byId(reg, id);
		const fault = old && orderFault(old, entry, addition.recordedAt);
		return fault ? [fault] : [];
	});
	return faults.length > 0
		? faults
		: retireFaults(reg, addition, additionFault);
}

export const isSameList = (
	a: readonly string[] | undefined,
	b: readonly string[],
) => JSON.stringify(a) === JSON.stringify(b);

const newKeyFaults = (reg: Register, newKeys: Plan["newKeys"] = {}) =>
	Object.entries(newKeys)
		.filter(([k, words]) => k in reg.keys && !isSameList(reg.keys[k], words)) // ruling:R8582-1
		.map(([k]) => `key ${k} is in ${KEYS_REL} already`);

const unreachableFault = ({ statement }: Draft) =>
	`"${statement}" has no key and governs no path, so no later filing, commit or close on its subject would be shown it: give it a key from ${KEYS_REL}, a new key or a governed path`;

function planFaults(reg: Register, plan: Plan): string[] {
	const { retire } = plan;
	return [
		...(retire ? retireFaults(reg, retire, newEntryFault) : []),
		...(retire && (plan.drafts ?? []).length === 0
			? ["a supersession or reversal writes its successor"]
			: []),
		...(plan.drafts ?? []).filter((d) => !isReachable(d)).map(unreachableFault),
		...newKeyFaults(reg, plan.newKeys),
	];
}

const retiredBy = (
	reg: Register,
	{ ids, as }: Retire,
	successor: Entry,
): Written["retired"] =>
	ids.flatMap((id) => {
		const old = byId(reg, id);
		return old ? [{ old, successor, as }] : [];
	});

const markOr = (mark: string | null | undefined, was: string | null) =>
	mark === undefined ? was : mark;

function watermarkRows(reg: Register, plan: Plan): object[] {
	const mark = plan.watermark;
	if (!mark) return [];
	return [
		{
			watermark: { issues: markOr(mark.issues, reg.watermark.issues) },
		},
	];
}

function render(registerText: string, rw: Rewrite, appended: object[]) {
	const deleted = new Set(rw.retired.map((r) => r.old.id));
	const changed = new Map(rw.changed.map((e) => [e.id, e]));
	const rows = parseJsonl(registerText).rows.flatMap((row) => {
		if (typeof row.id !== "string") return [row];
		return deleted.has(row.id) ? [] : [changed.get(row.id) ?? row];
	});
	return `${[...rows, ...appended].map((r) => JSON.stringify(r)).join("\n")}\n`;
}

export type Lists = Record<string, string[]>;

export interface Refused {
	faults: string[];
}

const malformed = (reg: Register) =>
	reg.faults.map((f) => `the register is malformed, fix it first: ${f}`);

function parseMarks(texts: Texts): { marks: Retired } | Refused {
	try {
		return { marks: parseRetired(texts.retired) };
	} catch (e) {
		return { faults: [`${RETIRED_REL}: ${caught(e).message}`] };
	}
}

function settle(
	texts: Texts,
	keys: object,
	register: string,
	written: Omit<Written, "texts">,
): Written | Refused {
	const next: Texts = {
		register,
		keys: `${JSON.stringify(keys, null, "\t")}\n`,
		retired: retireVanished(texts.retired, texts.register, register),
	};
	const { faults } = parseRegister(next.register, next.keys);
	return faults.length > 0 ? { faults } : { texts: next, ...written };
}

export function planAddition(
	texts: Texts,
	addition: Addition,
): Written | Refused {
	const reg = parseRegister(texts.register, texts.keys);
	const faults =
		reg.faults.length > 0 ? malformed(reg) : additionFaults(reg, addition);
	const entry = byId(reg, addition.addTo);
	if (faults.length > 0 || !entry) return { faults };
	const parsed = parseMarks(texts);
	if ("faults" in parsed) return parsed;
	const successor: Entry = {
		...entry,
		supersedes: [...(entry.supersedes ?? []), ...addition.ids],
	};
	const rw: Rewrite = {
		changed: [successor],
		retired: retiredBy(reg, addition, successor),
	};
	return settle(texts, reg.keys, render(texts.register, rw, []), {
		ids: [],
		retired: rw.retired,
	});
}

export function planChange(
	texts: Texts,
	change: (reg: Register) => { changed: Entry[] } | Refused,
	newKeys: Plan["newKeys"] = {},
): Written | Refused {
	const reg = parseRegister(texts.register, texts.keys);
	const faults =
		reg.faults.length > 0 ? malformed(reg) : newKeyFaults(reg, newKeys);
	if (faults.length > 0) return { faults };
	const planned = change(reg);
	if ("faults" in planned) return planned;
	const rw: Rewrite = { changed: planned.changed, retired: [] };
	const register = render(texts.register, rw, []);
	return settle(texts, { ...reg.keys, ...newKeys }, register, {
		ids: [],
		retired: [],
	});
}

export function planWrite(
	texts: Texts,
	plan: Plan,
	issue: number,
	reserve: Reserve,
): Written | Refused {
	const reg = parseRegister(texts.register, texts.keys);
	const faults = reg.faults.length > 0 ? malformed(reg) : planFaults(reg, plan);
	if (faults.length > 0) return { faults };

	const parsed = parseMarks(texts);
	if ("faults" in parsed) return parsed;
	const drafts = plan.drafts ?? [];
	let k = 0;
	if (drafts.length > 0)
		try {
			k = reserve(nextNumber(reg, parsed.marks, issue), drafts.length);
		} catch (e) {
			return { faults: [`no id was reserved: ${caught(e).message}`] };
		}
	const added: Entry[] = drafts.map((d) => ({
		id: mintedId(issue, k++),
		...d,
	}));
	const successor = added[0];
	if (plan.retire && successor) successor.supersedes = [...plan.retire.ids];
	const rw: Rewrite = {
		changed: [],
		retired:
			plan.retire && successor ? retiredBy(reg, plan.retire, successor) : [],
	};
	const register = render(texts.register, rw, [
		...added,
		...watermarkRows(reg, plan),
	]);
	return settle(texts, { ...reg.keys, ...plan.newKeys }, register, {
		ids: added.map((e) => e.id),
		retired: rw.retired,
	});
}
