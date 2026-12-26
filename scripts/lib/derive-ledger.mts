import { isObject, isStrings } from "./json-shape.mts";

type ListSpec =
	| { prefix: string }
	| { under: string }
	| { specs: string[]; dir: string };
export interface Frame {
	files: Set<string>;
	has: Map<string, boolean>;
	lists: Map<string, ListSpec>;
	literals: Map<string, Literal>;
	warnings: Set<string>;
}
interface Literal {
	module: string;
	name: string;
	value: string | null;
}
export interface Entry<T> {
	value: T;
	warnings: Iterable<string>;
	frame: () => Frame;
}
export type Lists = string[][];
export interface ParseStore {
	recall: (p: string) => Entry<Lists> | null;
	keep: (p: string, value: Lists, frame: Frame) => void;
}
export interface ParseStores<Kind extends string> {
	of: (kind: Kind) => ParseStore;
}
export type Parse<Kind extends string> = (
	kind: Kind,
	fn: (p: string) => Lists,
) => (p: string) => Lists;
export interface PathLookup {
	has: (p: string) => boolean;
}
export interface TrackedPaths extends PathLookup {
	list: (spec: ListSpec) => string[];
}
export type ListFilter = (spec: ListSpec) => (p: string) => boolean;

export function listSpec(v: unknown): ListSpec {
	if (isObject(v)) {
		const keys = Object.keys(v).sort().join(",");
		if (keys === "prefix" && typeof v.prefix === "string")
			return { prefix: v.prefix };
		if (keys === "under" && typeof v.under === "string")
			return { under: v.under };
		if (keys === "dir,specs" && typeof v.dir === "string" && isStrings(v.specs))
			return { specs: v.specs, dir: v.dir };
	}
	throw new Error(`a listing reads ${JSON.stringify(v)}`);
}

const newFrame = (): Frame => ({
	files: new Set(),
	has: new Map(),
	lists: new Map(),
	literals: new Map(),
	warnings: new Set(),
});

export interface ReadLedger {
	open: () => void;
	close: () => Frame;
	file: (p: string) => void;
	has: (p: string, answer: boolean) => void;
	list: (spec: ListSpec) => void;
	literal: (read: Literal) => void;
	warn: (said: Iterable<string>) => void;
	merge: (entry: Entry<unknown>) => void;
	warnings: () => string[];
}

export function newLedger(): ReadLedger {
	const stack: Frame[] = [];
	const said = new Set<string>();
	const warn = (lines: Iterable<string>) => {
		const heard = stack.at(-1)?.warnings ?? said;
		for (const w of lines) heard.add(w);
	};
	return {
		open: () => {
			stack.push(newFrame());
		},
		close: () => {
			const frame = stack.pop();
			if (frame === undefined) throw new Error("derive ledger: no frame open");
			return frame;
		},
		file: (p) => {
			stack.at(-1)?.files.add(p);
		},
		has: (p, answer) => {
			stack.at(-1)?.has.set(p, answer);
		},
		list: (spec) => {
			stack.at(-1)?.lists.set(JSON.stringify(spec), spec);
		},
		literal: (read) => {
			stack.at(-1)?.literals.set(`${read.module}\0${read.name}`, read);
		},
		warn,
		merge: (entry) => {
			warn(entry.warnings);
			const top = stack.at(-1);
			if (!top) return;
			const frame = entry.frame();
			for (const p of frame.files) top.files.add(p);
			for (const [p, a] of frame.has) top.has.set(p, a);
			for (const [k, s] of frame.lists) top.lists.set(k, s);
			for (const [k, l] of frame.literals) top.literals.set(k, l);
		},
		warnings: () => [...said],
	};
}

export class TracedPaths implements TrackedPaths {
	base: Set<string>;
	ledger: ReadLedger;
	filterOf: ListFilter;
	listed: Map<string, string[]>;

	constructor(base: Set<string>, ledger: ReadLedger, filterOf: ListFilter) {
		this.base = base;
		this.ledger = ledger;
		this.filterOf = filterOf;
		this.listed = new Map();
	}

	has(p: string): boolean {
		const answer = this.base.has(p);
		this.ledger.has(p, answer);
		return answer;
	}

	list(spec: ListSpec): string[] {
		this.ledger.list(spec);
		const key = JSON.stringify(spec);
		let found = this.listed.get(key);
		if (found === undefined) {
			found = [...this.base].filter(this.filterOf(spec));
			this.listed.set(key, found);
		}
		return found;
	}
}

export const tracedRead =
	(ledger: ReadLedger, read: (p: string) => string) =>
	(p: string): string => {
		ledger.file(p);
		return read(p);
	};

export function once<T>(fn: (p: string) => T): (p: string) => T {
	const kept = new Map<string, { value: T }>();
	return (p) => {
		let held = kept.get(p);
		if (held === undefined) {
			held = { value: fn(p) };
			kept.set(p, held);
		}
		return held.value;
	};
}

function deriveEntry<T>(
	ledger: ReadLedger,
	fn: (p: string) => T,
	p: string,
): Entry<T> {
	ledger.open();
	let value: T;
	try {
		value = fn(p);
	} catch (err) {
		ledger.close();
		throw err;
	}
	const frame = ledger.close();
	return { value, warnings: frame.warnings, frame: () => frame };
}

export function traced<T>(
	ledger: ReadLedger,
	fn: (p: string) => T,
	entryOf = (p: string) => deriveEntry(ledger, fn, p),
): (p: string) => T {
	const kept = new Map<string, Entry<T>>();
	return (p) => {
		let entry = kept.get(p);
		if (entry === undefined) {
			entry = entryOf(p);
			kept.set(p, entry);
		}
		ledger.merge(entry);
		return entry.value;
	};
}

export const tracedParse = (
	ledger: ReadLedger,
	fn: (p: string) => Lists,
	store: ParseStore,
): ((p: string) => Lists) =>
	traced(ledger, fn, (p) => {
		const held = store.recall(p);
		if (held !== null) return held;
		const entry = deriveEntry(ledger, fn, p);
		store.keep(p, entry.value, entry.frame());
		return entry;
	});
