import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { readText } from "./file-read.js";
import { parseJsonl } from "./jsonl.js";
import { byId, type Entry, parseRegister, type Register } from "./rulings.mts";
import {
	KEYS_REL,
	mintedId,
	mintPrefix,
	REGISTER_REL,
	RETIRED_REL,
} from "./rulings-paths.mts";
import {
	parseRetired,
	type Retired,
	retiredFloor,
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

export function nextAfter(ids: Iterable<string>, issue: number): number {
	const prefix = mintPrefix(issue);
	const taken = [...ids]
		.filter((id) => id.startsWith(prefix))
		.map((id) => Number(id.slice(prefix.length)))
		.filter(Number.isInteger);
	return Math.max(0, ...taken) + 1;
}

export const nextNumber = (
	reg: Register,
	retired: Retired,
	issue: number,
): number =>
	Math.max(
		retiredFloor(retired, issue) + 1,
		nextAfter(
			reg.entries.flatMap((e) => [e.id, ...(e.supersedes ?? [])]),
			issue,
		),
	);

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

function retireFaults(
	reg: Register,
	retire: NonNullable<Plan["retire"]>,
	id: string,
): string[] {
	const old = byId(reg, id);
	if (!old)
		return retire.isDelegated(id)
			? []
			: [`${id} is neither in the register nor a delegated decision's id`];
	if (!retire.byFounder())
		return [
			`${id} is a binding ruling: only an answered round, owed in this session or linked in --source, or the founder's own prose may ${retire.as === "reversed" ? "reverse" : "supersede"} it`,
		];
	return [];
}

function planFaults(reg: Register, plan: Plan): string[] {
	const { retire } = plan;
	return [
		...(retire
			? retire.ids.flatMap((id) => retireFaults(reg, retire, id))
			: []),
		...(plan.retire && (plan.drafts ?? []).length === 0
			? ["a supersession or reversal writes its successor"]
			: []),
		...Object.keys(plan.newKeys ?? {})
			.filter((k) => k in reg.keys)
			.map((k) => `key ${k} is in ${KEYS_REL} already`),
	];
}

function retireInto(reg: Register, plan: Plan, added: Entry[], rw: Rewrite) {
	const first = added[0];
	if (!plan.retire || !first) return;
	first.supersedes = [...plan.retire.ids];
	for (const id of plan.retire.ids) {
		if (!byId(reg, id)) continue;
		const old = entryOf(reg, id);
		rw.deleted.add(old.id);
		rw.retired.push({ old, successor: first, as: plan.retire.as });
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
	const rows = parseJsonl(registerText).rows.filter(
		(row) => typeof row.id !== "string" || !rw.deleted.has(row.id),
	);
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
	const rw: Rewrite = { deleted: new Set(), retired: [] };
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
