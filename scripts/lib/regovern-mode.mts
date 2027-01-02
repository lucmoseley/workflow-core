import { byId, parseRegister } from "./rulings.mts";
import { listed, nameEntries, readChangedIds } from "./rulings-change.mts";
import { type Flags, governsFaults, readWorkTree } from "./rulings-cli.mts";
import {
	isNoChange,
	isRegoverned,
	type PathChange,
	parseMove,
	pathsTaken,
	regovern,
} from "./rulings-regovern.mts";
import { type AppliedChange, isChangeUncommitted } from "./rulings-resume.mts";
import {
	type Lists,
	planChange,
	type Refused,
	type Texts,
} from "./rulings-write.mts";

export const PATH_FLAGS = ["--add-path", "--drop-path", "--move-path"];

interface Regovern {
	ids: string[];
	change: PathChange;
}

function readPathChange(root: string, lists: Lists, faults: string[]) {
	const [add = [], drop = [], moves = []] = PATH_FLAGS.map((f) =>
		listed(lists, f),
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
	const mode = { mode: "--regovern", takes: PATH_FLAGS };
	const ids = readChangedIds(flags, lists, mode, faults);
	const change = readPathChange(root, lists, faults);
	if (faults.length === 0 && isNoChange(change))
		faults.push(`--regovern takes at least one of ${PATH_FLAGS.join(", ")}`);
	return faults.length > 0 ? { faults } : { ids, change };
}

export function resolveRegovern(
	root: string,
	texts: Texts,
	asked: Regovern,
): { texts: Texts } | Refused {
	const reg = parseRegister(texts.register, texts.keys);
	const applied = {
		ids: asked.ids,
		field: "governs",
		isApplied: (e) => isRegoverned(e, asked.change),
	} as const satisfies AppliedChange;
	if (isChangeUncommitted(root, reg, applied)) return { texts }; // ruling:R8582-1
	return planChange(texts, (held) =>
		regovern(root, held, asked.ids, asked.change),
	);
}

export function buildRegovernMessage(
	texts: Texts,
	ids: readonly string[],
): { subject: string; body: string } {
	const reg = parseRegister(texts.register, texts.keys);
	return {
		subject: `Change what ${nameEntries(ids)} ${ids.length === 1 ? "governs" : "govern"}`,
		body: ids
			.map((id) => `${id} governs ${byId(reg, id)?.governs.join(", ")}.`)
			.join("\n"),
	};
}
