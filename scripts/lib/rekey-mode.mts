import type { Lists } from "./regovern-mode.mts";
import {
	byId,
	type Entry,
	isReachable,
	parseRegister,
	type Register,
} from "./rulings.mts";
import {
	entryIds,
	type Flags,
	flagText,
	parseNewKeys,
} from "./rulings-cli.mts";
import { isListUncommitted } from "./rulings-resume.mts";
import { planChange, type Texts } from "./rulings-write.mts";

export const KEY_FLAGS = ["--add-key", "--drop-key"];

interface Refused {
	faults: string[];
}

interface Rekey {
	ids: string[];
	add: string[];
	drop: string[];
	newKeys: Record<string, string[]>;
}

export function readRekey(flags: Flags, lists: Lists): Rekey | Refused {
	const faults: string[] = [];
	const taken = ["--rekey", "--new-key", ...KEY_FLAGS];
	const extra = Object.keys({ ...flags, ...lists }).filter(
		(f) => !taken.includes(f),
	);
	if (extra.length > 0)
		faults.push(`--rekey does not take ${extra.join(", ")}`);
	const ids = entryIds(flags, "--rekey", faults);
	if (!flagText(flags, "--rekey")) faults.push("--rekey names no entry id");
	const [add = [], drop = []] = KEY_FLAGS.map((f) =>
		(lists[f] ?? []).map((v) => v.trim()).filter(Boolean),
	);
	const newKeys = parseNewKeys(lists["--new-key"] ?? [], faults);
	const named = [...add, ...drop];
	const twice = new Set(named.filter((k, i) => named.indexOf(k) !== i));
	faults.push(
		...[...twice].map((k) => `${k} is named twice in one change`),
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
			: [`${id} would carry no key and govern no path`]),
	];
}

function rekey(reg: Register, asked: Rekey): { changed: Entry[] } | Refused {
	const entries = asked.ids.flatMap((id) => byId(reg, id) ?? []);
	const faults = [
		...asked.ids
			.filter((id) => !byId(reg, id))
			.map((id) => `${id} is not an entry in force`),
		...entries.flatMap((e) => entryFaults(e, asked)),
	];
	return faults.length > 0
		? { faults }
		: { changed: entries.map((e) => changeKeys(e, asked)) };
}

const isAppliedAlready = (reg: Register, { ids, add, drop }: Rekey) =>
	reg.faults.length === 0 &&
	ids.every((id) => {
		const keys = byId(reg, id)?.keys;
		return (
			keys !== undefined &&
			add.every((k) => keys.includes(k)) &&
			!drop.some((k) => keys.includes(k))
		);
	});

export function resolveRekey(
	root: string,
	texts: Texts,
	asked: Rekey,
): { texts: Texts } | Refused {
	const reg = parseRegister(texts.register, texts.keys);
	if (
		isAppliedAlready(reg, asked) &&
		isListUncommitted(root, reg, asked.ids, "keys")
	)
		return { texts }; // ruling:R8582-1
	return planChange(texts, (held) => rekey(held, asked), asked.newKeys);
}

export function buildRekeyMessage(
	texts: Texts,
	ids: readonly string[],
): { subject: string; body: string } {
	const reg = parseRegister(texts.register, texts.keys);
	const more = ids.length - 1;
	const who =
		more === 0
			? `${ids[0]}'s keys`
			: `the keys of ${ids[0]} and ${more} more ${more === 1 ? "entry" : "entries"}`;
	return {
		subject: `Change ${who}`,
		body: ids
			.map((id) => `${id}'s keys: ${byId(reg, id)?.keys.join(", ") || "none"}.`)
			.join("\n"),
	};
}
