import { byId, parseRegister, type Register } from "./rulings.mts";
import {
	entryIds,
	type Flags,
	flagText,
	governsFaults,
	readWorkTree,
} from "./rulings-cli.mts";
import {
	isNoChange,
	isRegoverned,
	type PathChange,
	parseMove,
	pathsTaken,
} from "./rulings-regovern.mts";
import { readCommittedEntries } from "./rulings-resume.mts";
import { isSameList, planRegovern, type Texts } from "./rulings-write.mts";

export const PATH_FLAGS = ["--add-path", "--drop-path", "--move-path"];

export type Lists = Record<string, string[]>;

interface Refused {
	faults: string[];
}

interface Regovern {
	ids: string[];
	change: PathChange;
}

function readPathChange(root: string, lists: Lists, faults: string[]) {
	const [add = [], drop = [], moves = []] = PATH_FLAGS.map((f) =>
		(lists[f] ?? []).map((v) => v.trim()).filter(Boolean),
	);
	const change: PathChange = {
		add,
		drop,
		moves: moves.flatMap((spec) => parseMove(spec, faults)),
	};
	const tree = readWorkTree(root);
	faults.push(
		...(typeof tree === "string"
			? [tree]
			: governsFaults(tree, pathsTaken(change), "the change names")),
	);
	return change;
}

export function readRegovern(
	root: string,
	flags: Flags,
	lists: Lists,
): Regovern | Refused {
	const faults: string[] = [];
	const given = Object.keys({ ...flags, ...lists });
	const extra = given.filter(
		(f) => f !== "--regovern" && !PATH_FLAGS.includes(f),
	);
	if (extra.length > 0)
		faults.push(`--regovern does not take ${extra.join(", ")}`);
	const ids = entryIds(flags, "--regovern", faults);
	if (!flagText(flags, "--regovern"))
		faults.push("--regovern names no entry id");
	const change = readPathChange(root, lists, faults);
	if (faults.length === 0 && isNoChange(change))
		faults.push(`--regovern takes at least one of ${PATH_FLAGS.join(", ")}`);
	return faults.length > 0 ? { faults } : { ids, change };
}

const isAppliedAlready = (reg: Register, { ids, change }: Regovern) =>
	reg.faults.length === 0 &&
	ids.every((id) => {
		const entry = byId(reg, id);
		return entry !== undefined && isRegoverned(entry, change);
	});

function isUncommitted(root: string, reg: Register, ids: readonly string[]) {
	const committed = new Map(readCommittedEntries(root).map((e) => [e.id, e]));
	return ids.some(
		(id) =>
			!isSameList(committed.get(id)?.governs, byId(reg, id)?.governs ?? []),
	);
}

export function resolveRegovern(
	root: string,
	texts: Texts,
	asked: Regovern,
): { texts: Texts } | Refused {
	const reg = parseRegister(texts.register, texts.keys);
	if (isAppliedAlready(reg, asked) && isUncommitted(root, reg, asked.ids))
		return { texts }; // ruling:R8582-1
	return planRegovern(root, texts, asked.ids, asked.change);
}

export function buildRegovernMessage(
	texts: Texts,
	ids: readonly string[],
): { subject: string; body: string } {
	const reg = parseRegister(texts.register, texts.keys);
	const more = ids.length - 1;
	const who =
		more === 0
			? `${ids[0]} governs`
			: `${ids[0]} and ${more} more ${more === 1 ? "entry" : "entries"} govern`;
	return {
		subject: `Change what ${who}`,
		body: ids
			.map((id) => `${id} governs ${byId(reg, id)?.governs.join(", ")}.`)
			.join("\n"),
	};
}
