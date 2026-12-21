import fs from "node:fs";
import path from "node:path";
import { readText } from "./file-read.js";
import { isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { DELEGATED_REL, ID, ID_FORM } from "./rulings-paths.mts";

export interface DelegatedRow {
	id: string;
	issue: number;
	comment: string;
	governs: string[];
	supersedes?: string[];
}

export interface Delegated {
	rows: DelegatedRow[];
	faults: string[];
}

const FIELDS = new Set(["id", "issue", "comment", "governs", "supersedes"]);

function rowFault(o: Record<string, unknown>) {
	const extra = Object.keys(o).filter((k) => !FIELDS.has(k));
	if (extra.length > 0) return `unknown field(s) ${extra.join(", ")}`;
	if (typeof o.id !== "string" || !ID.test(o.id))
		return `id must be ${ID_FORM}`;
	if (!Number.isInteger(o.issue) || (o.issue as number) < 1)
		return "issue must be an issue number";
	if (typeof o.comment !== "string" || !/^https:\/\/\S+$/.test(o.comment))
		return "comment must be the decision comment's URL";
	if (!isStrings(o.governs)) return "governs must be a list of paths";
	if (
		"supersedes" in o &&
		!(
			isStrings(o.supersedes) &&
			o.supersedes.length > 0 &&
			o.supersedes.every((id) => ID.test(id))
		)
	)
		return `supersedes must be a non-empty list, each ${ID_FORM}`;
	return null;
}

export function parseDelegated(text: string): Delegated {
	const parsed = parseJsonl(text);
	const faults = parsed.bad.map(
		(n) => `${DELEGATED_REL} line ${n}: not a JSON object`,
	);
	const rows: DelegatedRow[] = [];
	for (const { row, line } of parsed.entries) {
		const fault = rowFault(row);
		if (fault) faults.push(`${DELEGATED_REL} line ${line}: ${fault}`);
		else rows.push(row as unknown as DelegatedRow);
	}
	return { rows, faults };
}

export function readDelegated(root: string): Delegated {
	const r = readText(path.join(root, DELEGATED_REL));
	if (r.state === "unreadable")
		throw new Error(`${DELEGATED_REL} could not be read: ${r.message}`);
	return parseDelegated(r.state === "read" ? r.data : "");
}

export const delegatedIds = (root: string): Set<string> =>
	new Set(readDelegated(root).rows.map((r) => r.id));

export const delegatedRow = (r: {
	id: string;
	issue: number;
	comment: string;
	governs: readonly string[];
	supersedes?: readonly string[] | undefined;
}): DelegatedRow => ({
	id: r.id,
	issue: r.issue,
	comment: r.comment,
	governs: [...r.governs],
	...(r.supersedes?.length ? { supersedes: [...r.supersedes] } : {}),
});

export function appendDelegated(root: string, row: DelegatedRow): boolean {
	if (readDelegated(root).rows.some((r) => r.id === row.id)) return false;
	const file = path.join(root, DELEGATED_REL);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
	return true;
}

export function duplicateIds(
	registerIds: readonly string[],
	rows: readonly DelegatedRow[],
): string[] {
	const seen = new Set<string>();
	const twice = new Set<string>();
	for (const id of [...registerIds, ...rows.map((r) => r.id)]) {
		if (seen.has(id)) twice.add(id);
		seen.add(id);
	}
	return [...twice];
}
