import { isObject, isStrings } from "./json-shape.mts";

export type ListSpec =
	| { prefix: string }
	| { under: string }
	| { specs: string[]; dir: string };
export interface Frame {
	files: Set<string>;
	has: Map<string, boolean>;
	lists: Map<string, ListSpec>;
	warnings: Set<string>;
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

export const newFrame = (): Frame => ({
	files: new Set(),
	has: new Map(),
	lists: new Map(),
	warnings: new Set(),
});

export interface ReadLedger {
	open: () => void;
	close: () => Frame;
	file: (p: string) => void;
	has: (p: string, answer: boolean) => void;
	list: (spec: ListSpec) => void;
	warn: (said: string[]) => void;
	merge: (frame: Frame) => void;
}

export function newLedger(): ReadLedger {
	const stack: Frame[] = [];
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
		warn: (said) => {
			const top = stack.at(-1);
			if (top) for (const w of said) top.warnings.add(w);
		},
		merge: (frame) => {
			const top = stack.at(-1);
			if (!top) return;
			for (const p of frame.files) top.files.add(p);
			for (const [p, a] of frame.has) top.has.set(p, a);
			for (const [k, s] of frame.lists) top.lists.set(k, s);
			for (const w of frame.warnings) top.warnings.add(w);
		},
	};
}

export class TracedPaths {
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

export type TrackedPaths = Set<string> | TracedPaths;

export const listTracked = (
	tracked: TrackedPaths,
	spec: ListSpec,
	filterOf: ListFilter,
): string[] =>
	tracked instanceof TracedPaths
		? tracked.list(spec)
		: [...tracked].filter(filterOf(spec));

export function traced<T>(
	ledger: ReadLedger,
	fn: (p: string) => T,
): (p: string) => T {
	const kept = new Map<string, { value: T; frame: Frame }>();
	return (p) => {
		let entry = kept.get(p);
		if (entry === undefined) {
			ledger.open();
			let value: T;
			try {
				value = fn(p);
			} catch (err) {
				ledger.close();
				throw err;
			}
			entry = { value, frame: ledger.close() };
			kept.set(p, entry);
		}
		ledger.merge(entry.frame);
		return entry.value;
	};
}
