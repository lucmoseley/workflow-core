import { isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { ANCHORS_REL, ID, ID_FORM } from "./rulings-paths.mts";

export type TieRow = { path: string; ids: string[] } & (
	| { text: string }
	| { pointer: string }
);

export const normalise = (line: string) => line.trim().replace(/\s+/g, " ");

const ROW_KEYS = new Set(["path", "text", "pointer", "ids"]);

const idsFault = (ids: unknown) =>
	isStrings(ids) && ids.length > 0 && ids.every((id) => ID.test(id))
		? null
		: `ids must be a non-empty list, each ${ID_FORM}`;

function rowFault(o: Record<string, unknown>) {
	const extra = Object.keys(o).filter((k) => !ROW_KEYS.has(k));
	if (extra.length > 0) return `unknown field(s) ${extra.join(", ")}`;
	if (typeof o.path !== "string" || o.path === "")
		return "path must be a repo path";
	if ("text" in o === "pointer" in o)
		return "a row carries exactly one of text and pointer";
	if ("text" in o && (typeof o.text !== "string" || normalise(o.text) === ""))
		return "text must be the line's non-blank text";
	if (
		"pointer" in o &&
		(typeof o.pointer !== "string" || !o.pointer.startsWith("/"))
	)
		return 'pointer must be a JSON Pointer starting "/"';
	return idsFault(o.ids);
}

const toTie = (o: Record<string, unknown>): TieRow => {
	const base = { path: String(o.path), ids: o.ids as string[] };
	return typeof o.pointer === "string"
		? { ...base, pointer: o.pointer }
		: { ...base, text: normalise(String(o.text)) };
};

export function parseTies(text: string): { rows: TieRow[]; faults: string[] } {
	const parsed = parseJsonl(text);
	const faults = parsed.bad.map(
		(n) => `${ANCHORS_REL} line ${n}: not a JSON object`,
	);
	const rows: TieRow[] = [];
	for (const { row, line } of parsed.entries) {
		const fault = rowFault(row); // ruling:R8211-1
		if (fault) faults.push(`${ANCHORS_REL} line ${line}: ${fault}`);
		else rows.push(toTie(row));
	}
	return { rows, faults };
}
