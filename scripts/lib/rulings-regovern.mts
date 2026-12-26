import path from "node:path";
import { readText } from "./file-read.js";
import { splitPath } from "./governs-list.mts";
import { anchorIdsIn } from "./ruling-anchor-token.mts";
import { parseTies } from "./ruling-ties.mts";
import { byId, type Entry, type Register } from "./rulings.mts";
import { ANCHORS_REL } from "./rulings-paths.mts";

interface Move {
	from: string;
	to: string;
}

export interface PathChange {
	add: string[];
	drop: string[];
	moves: Move[];
}

const ARROW = " -> ";

export function parseMove(spec: string, faults: string[]): Move[] {
	const [from = "", to = "", ...more] = spec
		.split(ARROW)
		.map((side) => side.trim());
	if (from && to && more.length === 0) return [{ from, to }];
	faults.push(`--move-path "${spec}" must be "<from>${ARROW}<to>"`);
	return [];
}

export const pathsTaken = ({ add, moves }: PathChange): string[] => [
	...add,
	...moves.map((m) => m.to),
];

const pathsLeft = ({ drop, moves }: PathChange): string[] => [
	...drop,
	...moves.map((m) => m.from),
];

export const isNoChange = ({ add, drop, moves }: PathChange): boolean =>
	add.length + drop.length + moves.length === 0;

export const isRegoverned = (entry: Entry, change: PathChange): boolean =>
	pathsTaken(change).every((p) => entry.governs.includes(p)) &&
	!pathsLeft(change).some((p) => entry.governs.includes(p));

function changeGoverns({ governs }: Entry, change: PathChange): string[] {
	const movedTo = new Map(change.moves.map((m) => [m.from, m.to]));
	const kept = governs
		.filter((p) => !change.drop.includes(p))
		.map((p) => movedTo.get(p) ?? p);
	return [...new Set([...kept, ...change.add])];
}

const isWithinFile = ({ from, to }: Move) =>
	splitPath(from).file === splitPath(to).file;

function readCarriedIds(root: string, file: string): Set<string> {
	const text = readRepoText(root, file);
	if (text === null) return new Set();
	const ties = parseTies(readRepoText(root, ANCHORS_REL) ?? "");
	if (ties.faults.length > 0)
		throw new Error(`${ANCHORS_REL} is malformed: ${ties.faults.join("; ")}`);
	const tied = ties.rows.filter((row) => row.path === file);
	return new Set([...anchorIdsIn(text), ...tied.flatMap((row) => row.ids)]);
}

export function readRepoText(root: string, rel: string): string | null {
	const read = readText(path.join(root, rel));
	if (read.state === "unreadable")
		throw new Error(`${rel} could not be read: ${read.message}`);
	return read.state === "read" ? read.data : null;
}

function anchoredFaults(root: string, id: string, change: PathChange) {
	const left = [
		...change.drop,
		...change.moves.filter((m) => !isWithinFile(m)).map((m) => m.from),
	];
	return left.flatMap((p) => {
		const { file } = splitPath(p);
		if (!readCarriedIds(root, file).has(id)) return []; // ruling:R8582-2
		return [
			`${id} keeps ${p}: ${file} still carries ruling:${id}, inline or in ${ANCHORS_REL}. Take the anchor off that file first`,
		];
	});
}

function entryFaults(root: string, entry: Entry, change: PathChange) {
	const { id, governs } = entry;
	const held = governs.join(", ") || "no path";
	return [
		...pathsLeft(change)
			.filter((p) => !governs.includes(p))
			.map((p) => `${id} does not govern ${p}; it governs ${held}`),
		...change.add
			.filter((p) => governs.includes(p))
			.map((p) => `${id} governs ${p} already`),
		...anchoredFaults(root, id, change),
		...(changeGoverns(entry, change).length === 0
			? [`${id} would govern nothing`] // ruling:R8582-2
			: []),
	];
}

function clashFaults(change: PathChange): string[] {
	const targets = new Set(change.moves.map((m) => m.to));
	const named = [...change.add, ...targets, ...pathsLeft(change)];
	const twice = new Set(named.filter((p, i) => named.indexOf(p) !== i));
	return [...twice].map((p) => `${p} is named twice in one change`);
}

export function regovern(
	root: string,
	reg: Register,
	ids: readonly string[],
	change: PathChange,
): { changed: Entry[] } | { faults: string[] } {
	const entries = ids.flatMap((id) => byId(reg, id) ?? []);
	const faults = [
		...ids
			.filter((id) => !byId(reg, id))
			.map((id) => `${id} is not an entry in force`),
		...clashFaults(change),
		...entries.flatMap((e) => entryFaults(root, e, change)),
	];
	if (faults.length > 0) return { faults };
	const changed = entries.map((e) => ({
		...e,
		governs: changeGoverns(e, change), // ruling:R8582-2
	}));
	return { changed };
}
