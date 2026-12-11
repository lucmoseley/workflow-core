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
} from "./rulings-paths.mts";

type Retirement = "superseded" | "reversed";
type Class = Entry["class"];

export type Draft = Omit<Entry, "id" | "status" | "supersededBy"> & {
	status?: "in-force" | "pending";
};

export interface Plan {
	drafts?: Draft[];
	newKeys?: Record<string, string[]>;
	retire?: { id: string; as: Retirement; byFounder: boolean };
	confirm?: string[];
	classes?: Record<string, Class>;
	reject?: string[];
	watermark?: { issues?: string | null; ledger?: string | null };
}

export type Reserve = (next: number, count: number) => number;

export const NO_RESERVE: Reserve = (next) => next;

export interface Texts {
	register: string;
	keys: string;
}

export interface Written {
	texts: Texts;
	ids: string[];
	retired: { old: Entry; successor: Entry; as: Retirement }[];
}

function nextNumber(reg: Register, issue: number): number {
	const prefix = mintPrefix(issue);
	const taken = reg.entries
		.filter((e) => e.id.startsWith(prefix))
		.map((e) => Number(e.id.slice(prefix.length)));
	return Math.max(0, ...taken) + 1;
}

export function readTexts(root: string): Texts {
	const read = (rel: string) => {
		const r = readText(path.join(root, rel));
		if (r.state === "unreadable")
			throw new Error(`${rel} could not be read: ${r.message}`);
		return r.state === "read" ? r.data : "";
	};
	return { register: read(REGISTER_REL), keys: read(KEYS_REL) };
}

export function writeTexts(root: string, texts: Texts): void {
	writeFileAtomic(path.join(root, REGISTER_REL), texts.register, {
		mkdir: true,
	});
	writeFileAtomic(path.join(root, KEYS_REL), texts.keys, { mkdir: true });
}

export const REGISTER_PATHS = [REGISTER_REL, KEYS_REL];

interface Rewrite {
	edits: Map<string, Partial<Entry>>;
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
): string[] {
	const old = byId(reg, retire.id);
	if (!old) return [`${retire.id} is not in the register`];
	if (old.status !== "in-force")
		return [
			`${retire.id} is ${old.status}, not in force, so it cannot be ${retire.as}`,
		];
	if (old.class === "binding" && !retire.byFounder)
		return [
			`${retire.id} is binding: only an answered round or the founder's own prose may ${retire.as === "reversed" ? "reverse" : "supersede"} it`,
		];
	return [];
}

function confirmFaults(reg: Register, ids: readonly string[]): string[] {
	return ids.flatMap((id) => {
		const e = byId(reg, id);
		if (!e) return [`${id} is not in the register`];
		if (e.confirmed) return [`${id} is confirmed already`];
		return [];
	});
}

function rejectFaults(reg: Register, ids: readonly string[]): string[] {
	return ids.flatMap((id) => {
		const e = byId(reg, id);
		if (!e) return [`${id} is not in the register`];
		if (e.status !== "pending" || !e.replaces)
			return [
				`${id} is not a pending replacement, so there is nothing to reject`,
			];
		return [];
	});
}

function planFaults(reg: Register, plan: Plan): string[] {
	const confirming = plan.confirm ?? [];
	return [
		...(plan.retire ? retireFaults(reg, plan.retire) : []),
		...(plan.retire && (plan.drafts ?? []).length === 0
			? ["a supersession or reversal writes its successor"]
			: []),
		...confirmFaults(reg, confirming),
		...rejectFaults(reg, plan.reject ?? []),
		...Object.keys(plan.newKeys ?? {})
			.filter((k) => k in reg.keys)
			.map((k) => `key ${k} is in ${KEYS_REL} already`),
		...Object.keys(plan.classes ?? {})
			.filter((id) => !confirming.includes(id))
			.map((id) => `a class for ${id} is set only while confirming it`),
	];
}

function edit(rw: Rewrite, id: string, change: Partial<Entry>) {
	rw.edits.set(id, { ...rw.edits.get(id), ...change });
}

function retireInto(reg: Register, plan: Plan, added: Entry[], rw: Rewrite) {
	const first = added[0];
	if (!plan.retire || !first) return;
	const old = entryOf(reg, plan.retire.id);
	if (first.status === "pending") {
		first.replaces = { id: old.id, as: plan.retire.as };
		return;
	}
	edit(rw, old.id, { status: plan.retire.as, supersededBy: first.id });
	rw.retired.push({ old, successor: first, as: plan.retire.as });
}

function confirmInto(reg: Register, plan: Plan, rw: Rewrite) {
	for (const id of plan.confirm ?? []) {
		const e = entryOf(reg, id);
		const cls = plan.classes?.[id];
		edit(rw, id, { confirmed: true, ...(cls ? { class: cls } : {}) });
		if (e.status !== "pending" || !e.replaces) continue;
		edit(rw, id, { status: "in-force" });
		const old = entryOf(reg, e.replaces.id);
		edit(rw, old.id, { status: e.replaces.as, supersededBy: id });
		rw.retired.push({
			old,
			successor: { ...e, status: "in-force" },
			as: e.replaces.as,
		});
	}
}

function rejectInto(reg: Register, plan: Plan, rw: Rewrite) {
	for (const id of plan.reject ?? [])
		edit(rw, id, {
			status: "reversed",
			supersededBy: entryOf(reg, id).replaces?.id,
			confirmed: true,
		});
}

const markOr = (mark: string | null | undefined, was: string | null) =>
	mark === undefined ? was : mark;

function watermarkRows(reg: Register, plan: Plan): object[] {
	const mark = plan.watermark;
	if (!mark) return [];
	return [
		{
			watermark: {
				issues: markOr(mark.issues, reg.watermark.issues),
				ledger: markOr(mark.ledger, reg.watermark.ledger),
			},
		},
	];
}

function render(registerText: string, rw: Rewrite, appended: object[]) {
	const rows = parseJsonl(registerText).rows.map((row) => {
		const change =
			typeof row.id === "string" ? rw.edits.get(row.id) : undefined;
		return change ? { ...row, ...change } : row;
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

	const drafts = plan.drafts ?? [];
	let k = 0;
	if (drafts.length > 0)
		try {
			k = reserve(nextNumber(reg, issue), drafts.length);
		} catch (e) {
			return { faults: [`no id was reserved: ${caught(e).message}`] };
		}
	const added: Entry[] = drafts.map((d) => ({
		id: mintedId(issue, k++),
		...d,
		status: d.status ?? "in-force",
	}));
	const rw: Rewrite = { edits: new Map(), retired: [] };
	retireInto(reg, plan, added, rw);
	confirmInto(reg, plan, rw);
	rejectInto(reg, plan, rw);
	const next: Texts = {
		register: render(texts.register, rw, [
			...added,
			...watermarkRows(reg, plan),
		]),
		keys: `${JSON.stringify({ ...reg.keys, ...plan.newKeys }, null, "\t")}\n`,
	};
	const check = parseRegister(next.register, next.keys);
	if (check.faults.length > 0) return { faults: check.faults };
	return { texts: next, ids: added.map((e) => e.id), retired: rw.retired };
}
