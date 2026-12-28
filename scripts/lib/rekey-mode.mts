import {
	byId,
	type Entry,
	isReachable,
	parseRegister,
	type Register,
} from "./rulings.mts";
import {
	absentFaults,
	listed,
	nameEntries,
	readChangedIds,
	twiceFaults,
} from "./rulings-change.mts";
import { type Flags, parseNewKeys } from "./rulings-cli.mts";
import { type AppliedChange, isChangeUncommitted } from "./rulings-resume.mts";
import {
	isSameList,
	type Lists,
	planChange,
	type Refused,
	type Texts,
} from "./rulings-write.mts";

export const KEY_FLAGS = ["--add-key", "--drop-key"];

interface Rekey {
	ids: string[];
	add: string[];
	drop: string[];
	newKeys: Record<string, string[]>;
}

export function readRekey(flags: Flags, lists: Lists): Rekey | Refused {
	const faults: string[] = [];
	const mode = { mode: "--rekey", takes: ["--new-key", ...KEY_FLAGS] };
	const ids = readChangedIds(flags, lists, mode, faults);
	const [add = [], drop = []] = KEY_FLAGS.map((f) => listed(lists, f));
	const newKeys = parseNewKeys(lists["--new-key"] ?? [], faults);
	const named = [...add, ...drop];
	faults.push(
		...twiceFaults(named),
		...Object.keys(newKeys)
			.filter((k) => !add.includes(k))
			.map((k) => `new key ${k} goes on no entry: name it with --add-key too`),
	);
	if (named.length === 0)
		faults.push(`--rekey takes at least one of ${KEY_FLAGS.join(", ")}`);
	return faults.length > 0 ? { faults } : { ids, add, drop, newKeys };
}

const changeKeys = (entry: Entry, { add, drop }: Rekey): Entry => ({
	...entry,
	keys: [...entry.keys.filter((k) => !drop.includes(k)), ...add],
});

function entryFaults(entry: Entry, asked: Rekey): string[] {
	const { id, keys } = entry;
	const held = keys.join(", ") || "none";
	return [
		...asked.drop
			.filter((k) => !keys.includes(k))
			.map((k) => `${id} does not carry key ${k}; its keys: ${held}`),
		...asked.add
			.filter((k) => keys.includes(k))
			.map((k) => `${id} carries key ${k} already`),
		...(isReachable(changeKeys(entry, asked))
			? []
			: [
					`${id} would carry no key and govern no path: add a key in the same change, or give it a path with --regovern first`,
				]),
	];
}

function rekey(reg: Register, asked: Rekey): { changed: Entry[] } | Refused {
	const entries = asked.ids.flatMap((id) => byId(reg, id) ?? []);
	const faults = [
		...absentFaults(reg, asked.ids),
		...entries.flatMap((e) => entryFaults(e, asked)),
	];
	return faults.length > 0
		? { faults }
		: { changed: entries.map((e) => changeKeys(e, asked)) };
}

const isRekeyed =
	(reg: Register, { add, drop, newKeys }: Rekey) =>
	({ keys }: Entry) =>
		add.every((k) => keys.includes(k)) &&
		!drop.some((k) => keys.includes(k)) &&
		Object.entries(newKeys).every(([k, words]) =>
			isSameList(reg.keys[k], words),
		);

export function resolveRekey(
	root: string,
	texts: Texts,
	asked: Rekey,
): { texts: Texts } | Refused {
	const reg = parseRegister(texts.register, texts.keys);
	const applied = {
		ids: asked.ids,
		field: "keys",
		isApplied: isRekeyed(reg, asked),
	} as const satisfies AppliedChange;
	if (isChangeUncommitted(root, reg, applied)) return { texts }; // ruling:R8582-1
	return planChange(texts, (held) => rekey(held, asked), asked.newKeys);
}

export function buildRekeyMessage(
	texts: Texts,
	ids: readonly string[],
): { subject: string; body: string } {
	const reg = parseRegister(texts.register, texts.keys);
	return {
		subject: `Change ${ids.length === 1 ? `${ids[0]}'s keys` : `the keys of ${nameEntries(ids)}`}`,
		body: ids
			.map((id) => `${id}'s keys: ${byId(reg, id)?.keys.join(", ") || "none"}.`)
			.join("\n"),
	};
}
