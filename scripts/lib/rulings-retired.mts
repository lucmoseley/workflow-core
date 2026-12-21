import path from "node:path";
import { orFallback } from "./caught.js";
import { dataOrThrow, readText } from "./file-read.js";
import { isObject } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { strings } from "./rulings-cut.mts";
import { parseMintedId, RETIRED_REL } from "./rulings-paths.mts";

export type Retired = Record<string, number>;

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

export const readRetired = (root: string): Retired =>
	parseRetired(dataOrThrow(readText(path.join(root, RETIRED_REL))) ?? "");

export function parseNamedIds(registerText: string): Set<string> {
	const ids = new Set<string>();
	for (const row of parseJsonl(registerText).rows) {
		if (typeof row.id === "string") ids.add(row.id);
		for (const id of strings(row.supersedes)) ids.add(id);
	}
	return ids;
}

export function raiseMarks(marks: Retired, ids: Iterable<string>): Retired {
	const out = { ...marks };
	for (const id of ids) {
		const m = parseMintedId(id);
		if (m) out[m.issue] = Math.max(out[m.issue] ?? 0, m.k);
	}
	return out;
}

export function retireVanished(
	retiredText: string,
	before: string,
	after: string,
): string {
	const kept = parseNamedIds(after);
	const gone = [...parseNamedIds(before)].filter((id) => !kept.has(id));
	if (gone.length === 0) return retiredText;
	const marks = parseRetired(retiredText);
	const next = raiseMarks(marks, gone);
	return JSON.stringify(next) === JSON.stringify(marks)
		? retiredText
		: renderRetired(next);
}

const parseOrNull = (text: string): Retired | null =>
	orFallback(() => parseRetired(text), null);

export function mergeRetiredText(
	_base: string,
	trunk: string,
	branch: string,
): string | null {
	const [t, b] = [trunk, branch].map(parseOrNull);
	if (!t || !b) return null;
	const merged = { ...t };
	for (const [k, n] of Object.entries(b))
		merged[k] = Math.max(merged[k] ?? 0, n);
	return renderRetired(merged);
}
