import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { readText } from "./file-read.js";
import { parseJsonl } from "./jsonl.js";
import { byId, type Entry, parseRegister, type Register } from "./rulings.mts";
import {
	KEYS_REL,
	mintedId,
	PAID_REL,
	REGISTER_REL,
	RETIRED_REL,
} from "./rulings-paths.mts";
import {
	parseRetired,
	type Retired,
	raiseMarks,
	retireVanished,
} from "./rulings-retired.mts";

type Retirement = "superseded" | "reversed";

export type Draft = Omit<Entry, "id">;

export interface Plan {
	drafts?: Draft[];
	newKeys?: Record<string, string[]>;
	retire?: {
		ids: string[];
		as: Retirement;
		addTo?: string;
		byFounder: () => boolean;
		isDelegated: (id: string) => boolean;
	};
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
	const read = (rel: string) => {
		const r = readText(path.join(root, rel));
		if (r.state === "unreadable")
			throw new Error(`${rel} could not be read: ${r.message}`);
		return r.state === "read" ? r.data : "";
	};
	return {
		register: read(REGISTER_REL),
		keys: read(KEYS_REL),
		retired: read(RETIRED_REL),
	};
}

export function writeTexts(root: string, texts: Texts): void {
	writeFileAtomic(path.join(root, REGISTER_REL), texts.register, {
		mkdir: true,
	});
	writeFileAtomic(path.join(root, KEYS_REL), texts.keys, { mkdir: true });
	if (texts.retired)
		writeFileAtomic(path.join(root, RETIRED_REL), texts.retired, {
			mkdir: true,
		});
}

const REGISTER_PATHS = [REGISTER_REL, KEYS_REL];

export const writtenPaths = (texts: Texts): string[] =>
	texts.retired ? [...REGISTER_PATHS, RETIRED_REL] : REGISTER_PATHS;

interface Rewrite {
	deleted: Set<string>;
	changed: Map<string, Entry>;
	retired: Written["retired"];
}

function entryOf(reg: Register, id: string): Entry {
	const e = byId(reg, id);
	if (!e)
		throw new Error(
			`${id} passed the plan's checks but is not in the register`,
		);
	return e;
}

type Retire = NonNullable<Plan["retire"]>;

const unbackedFault = (id: string, { as, addTo }: Retire) =>
	addTo
		? `${id} is a binding ruling, and no answer of the founder's is found behind ${addTo}: no question in ${PAID_REL} names it, and its source links no round he answered. Where a message of his this session ends ${id}, re-run with --said "<that message, or a passage of it, word for word>"`
		: `${id} is a binding ruling: only an answered round, owed in this session or linked in --source, or the founder's own message may ${as === "reversed" ? "reverse" : "supersede"} it. Judge by what he meant, whatever his wording: where a message of his this session changes the ruling, re-run with --words founder-prose --said "<that message, or a passage of it, word for word>"; where an answer already recorded ended it, add it to that answer with --add-to <its entry's id>`;

function retireFaults(
	reg: Register,
	retire: Retire,
	isBacked: boolean,
	id: string,
): string[] {
	const old = byId(reg, id);
	if (!old)
		return retire.isDelegated(id)
			? []
			: [`${id} is neither in the register nor a delegated decision's id`];
	return isBacked ? [] : [unbackedFault(id, retire)];
}

function addToFaults(reg: Register, { ids, addTo }: Retire): string[] {
	if (!addTo) return [];
	const entry = byId(reg, addTo);
	if (!entry) return [`${addTo} is not in force in the register`];
	return ids.flatMap((id) => {
		if (id === addTo) return [`${id} cannot supersede itself`];
		const old = byId(reg, id);
		return old && old.date > entry.date
			? [
					`${id} was made on ${old.date}, after ${addTo} (${entry.date}), so that answer did not end it`,
				]
			: [];
	});
}

function allRetireFaults(reg: Register, retire: Retire): string[] {
	const faults = addToFaults(reg, retire);
	if (faults.length > 0) return faults;
	const isBacked = retire.ids.some((id) => byId(reg, id)) && retire.byFounder();
	return retire.ids.flatMap((id) => retireFaults(reg, retire, isBacked, id));
}

function planFaults(reg: Register, plan: Plan): string[] {
	const { retire } = plan;
	return [
		...(retire ? allRetireFaults(reg, retire) : []),
		...(retire && !retire.addTo && (plan.drafts ?? []).length === 0
			? ["a supersession or reversal writes its successor"]
			: []),
		...Object.keys(plan.newKeys ?? {})
			.filter((k) => k in reg.keys)
			.map((k) => `key ${k} is in ${KEYS_REL} already`),
	];
}

function retireInto(reg: Register, plan: Plan, added: Entry[], rw: Rewrite) {
	if (!plan.retire) return;
	const { addTo, ids } = plan.retire;
	const successor = addTo ? { ...entryOf(reg, addTo) } : added[0];
	if (!successor) return;
	successor.supersedes = [
		...new Set([...(successor.supersedes ?? []), ...ids]),
	];
	if (addTo) rw.changed.set(addTo, successor);
	for (const id of ids) {
		if (!byId(reg, id)) continue;
		const old = entryOf(reg, id);
		rw.deleted.add(old.id);
		rw.retired.push({ old, successor, as: plan.retire.as });
	}
}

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
	const rows = parseJsonl(registerText).rows.flatMap((row) => {
		if (typeof row.id !== "string") return [row];
		return rw.deleted.has(row.id) ? [] : [rw.changed.get(row.id) ?? row];
	});
	return `${[...rows, ...appended].map((r) => JSON.stringify(r)).join("\n")}\n`;
}

export function planWrite(
	texts: Texts,
	plan: Plan,
	issue: number,
	reserve: Reserve,
): Written | { faults: string[] } {
	const reg = parseRegister(texts.register, texts.keys);
	if (reg.faults.length > 0)
		return {
			faults: reg.faults.map(
				(f) => `the register is malformed, fix it first: ${f}`,
			),
		};
	const faults = planFaults(reg, plan);
	if (faults.length > 0) return { faults };

	let retired: Retired;
	try {
		retired = parseRetired(texts.retired);
	} catch (e) {
		return { faults: [`${RETIRED_REL}: ${caught(e).message}`] };
	}
	const drafts = plan.drafts ?? [];
	let k = 0;
	if (drafts.length > 0)
		try {
			k = reserve(nextNumber(reg, retired, issue), drafts.length);
		} catch (e) {
			return { faults: [`no id was reserved: ${caught(e).message}`] };
		}
	const added: Entry[] = drafts.map((d) => ({
		id: mintedId(issue, k++),
		...d,
	}));
	const rw: Rewrite = {
		deleted: new Set(),
		changed: new Map(),
		retired: [],
	};
	retireInto(reg, plan, added, rw);
	const register = render(texts.register, rw, [
		...added,
		...watermarkRows(reg, plan),
	]);
	const next: Texts = {
		register,
		keys: `${JSON.stringify({ ...reg.keys, ...plan.newKeys }, null, "\t")}\n`,
		retired: retireVanished(texts.retired, texts.register, register),
	};
	const check = parseRegister(next.register, next.keys);
	if (check.faults.length > 0) return { faults: check.faults };
	return { texts: next, ids: added.map((e) => e.id), retired: rw.retired };
}
