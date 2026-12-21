import { isObject } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { strings } from "./rulings-cut.mts";

export type Retired = Record<string, number>;

const MINTED = /^R([1-9]\d*)-([1-9]\d*)$/;

export function parseRetired(text: string): Retired {
	if (!text.trim()) return {};
	const value: unknown = JSON.parse(text);
	if (
		!isObject(value) ||
		!Object.entries(value).every(
			([k, n]) => /^[1-9]\d*$/.test(k) && Number.isInteger(n) && Number(n) > 0,
		)
	)
		throw new Error(
			"the retired-ids file is not a map of ticket to its highest retired number",
		);
	return value as Retired;
}

export const renderRetired = (marks: Retired): string =>
	`${JSON.stringify(
		Object.fromEntries(
			Object.entries(marks).sort(([a], [b]) => Number(a) - Number(b)),
		),
		null,
		"\t",
	)}\n`;

export const retiredFloor = (marks: Retired, issue: number): number =>
	marks[String(issue)] ?? 0;

export function namedIds(registerText: string): Set<string> {
	const ids = new Set<string>();
	for (const row of parseJsonl(registerText).rows) {
		if (typeof row.id === "string") ids.add(row.id);
		for (const id of strings(row.supersedes)) ids.add(id);
	}
	return ids;
}

export function raise(marks: Retired, ids: Iterable<string>): Retired {
	const out = { ...marks };
	for (const id of ids) {
		const m = MINTED.exec(id);
		if (!m) continue;
		const [, issue = "", k = ""] = m;
		out[issue] = Math.max(out[issue] ?? 0, Number(k));
	}
	return out;
}

/** The retired-ids text after a register write: every minted id `before` names and `after` does not raises its ticket's mark. */
export function retireVanished(
	retiredText: string,
	before: string,
	after: string,
): string {
	const kept = namedIds(after);
	const gone = [...namedIds(before)].filter((id) => !kept.has(id));
	if (gone.length === 0) return retiredText;
	const marks = parseRetired(retiredText);
	const next = raise(marks, gone);
	return JSON.stringify(next) === JSON.stringify(marks)
		? retiredText
		: renderRetired(next);
}

export function mergeRetiredText(
	_base: string,
	trunk: string,
	branch: string,
): string | null {
	try {
		const t = parseRetired(trunk);
		const merged = { ...t };
		for (const [k, n] of Object.entries(parseRetired(branch)))
			merged[k] = Math.max(merged[k] ?? 0, n);
		return renderRetired(merged);
	} catch {
		return null;
	}
}
