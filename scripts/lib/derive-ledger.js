const { isObject, isStrings } = require("./json-shape.mts");

/**
 * @typedef {{ prefix: string } | { under: string } | { specs: string[], dir: string }} ListSpec
 * @typedef {{ files: Set<string>, has: Map<string, boolean>,
 *   lists: Map<string, ListSpec>, warnings: Set<string> }} Frame
 * @typedef {(spec: ListSpec) => (p: string) => boolean} ListFilter
 */

/** @param {unknown} v @returns {ListSpec} */
function listSpec(v) {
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

/** @returns {Frame} */
const newFrame = () => ({
	files: new Set(),
	has: new Map(),
	lists: new Map(),
	warnings: new Set(),
});

/**
 * @typedef {{ open: () => void, close: () => Frame, file: (p: string) => void,
 *   has: (p: string, answer: boolean) => void, list: (spec: ListSpec) => void,
 *   warn: (said: string[]) => void, merge: (frame: Frame) => void }} ReadLedger
 */

/** @returns {ReadLedger} */
function newLedger() {
	/** @type {Frame[]} */
	const stack = [];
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

class TracedPaths {
	/**
	 * @param {Set<string>} base
	 * @param {ReadLedger} ledger
	 * @param {ListFilter} filterOf
	 */
	constructor(base, ledger, filterOf) {
		this.base = base;
		this.ledger = ledger;
		this.filterOf = filterOf;
		/** @type {Map<string, string[]>} */
		this.listed = new Map();
	}

	/** @param {string} p */
	has(p) {
		const answer = this.base.has(p);
		this.ledger.has(p, answer);
		return answer;
	}

	/** @param {ListSpec} spec @returns {string[]} */
	list(spec) {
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

/** @typedef {Set<string> | TracedPaths} TrackedPaths */

/**
 * @param {TrackedPaths} tracked
 * @param {ListSpec} spec
 * @param {ListFilter} filterOf
 * @returns {string[]}
 */
const listTracked = (tracked, spec, filterOf) =>
	tracked instanceof TracedPaths
		? tracked.list(spec)
		: [...tracked].filter(filterOf(spec));

/**
 * @template T
 * @param {ReadLedger} ledger
 * @param {(p: string) => T} fn
 * @returns {(p: string) => T}
 */
function traced(ledger, fn) {
	/** @type {Map<string, { value: T, frame: Frame }>} */
	const kept = new Map();
	return (p) => {
		let entry = kept.get(p);
		if (entry === undefined) {
			ledger.open();
			/** @type {T} */
			let value;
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

module.exports = {
	TracedPaths,
	listSpec,
	listTracked,
	newFrame,
	newLedger,
	traced,
};
