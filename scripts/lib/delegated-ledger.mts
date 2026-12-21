import fs from "node:fs";
import path from "node:path";
import { idIn, parseLists } from "./delegated-decision.js";
import { readText } from "./file-read.js";
import { isNotFound } from "./gh.js";
import { isStrings, stringMembers } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { hasLine } from "./marker-line.js";
import { DELEGATED_REL, ID, ID_FORM, parseMintedId } from "./rulings-paths.mts";

export interface DelegatedRow {
	id: string;
	issue: number;
	comment: string;
	governs: string[];
	supersedes?: string[];
}

interface Delegated {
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

export const readDelegatedIds = (root: string): Set<string> =>
	new Set(readDelegated(root).rows.map((r) => r.id));

export const delegatedRow = (r: {
	id: string;
	issue: number;
	comment: string;
	governs: readonly string[];
	supersedes: readonly string[] | undefined;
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

export function duplicateIds(ids: readonly string[]): string[] {
	const seen = new Set<string>();
	const twice = new Set<string>();
	for (const id of ids) {
		if (seen.has(id)) twice.add(id);
		seen.add(id);
	}
	return [...twice];
}

interface Found {
	rows: DelegatedRow[];
	unresolved: string[];
}

interface Sources {
	anchored: readonly string[];
	held: ReadonlySet<string>;
	markers: readonly Record<string, unknown>[];
	comment: (id: string, issue: number) => DelegatedRow | null;
}

function fromMarkers(
	markers: Sources["markers"],
	id: string,
): DelegatedRow | null {
	const m = markers.findLast((r) => r.id === id);
	if (!m || typeof m.comment !== "string" || typeof m.issue !== "number")
		return null;
	return delegatedRow({
		id,
		issue: m.issue,
		comment: m.comment,
		governs: stringMembers(m.governs),
		supersedes: stringMembers(m.supersedes),
	});
}

export function findRows(src: Sources): Found {
	const rows: DelegatedRow[] = [];
	const unresolved: string[] = [];
	const wanted = [...new Set(src.anchored)]
		.filter((id) => ID.test(id) && !src.held.has(id))
		.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
	for (const id of wanted) {
		const minted = parseMintedId(id);
		const row =
			fromMarkers(src.markers, id) ??
			(minted ? src.comment(id, Number(minted.issue)) : null);
		if (row) rows.push(row);
		else unresolved.push(id);
	}
	return { rows, unresolved };
}

interface PostedComment {
	body: string;
	html_url: string;
}

export function commentsOrNoneIfGone<C extends PostedComment>(
	read: () => C[],
): C[] {
	try {
		return read();
	} catch (e) {
		if (isNotFound(e)) return [];
		throw e;
	}
}

export function rowFromComments(
	comments: readonly { body: string; html_url: string }[],
	id: string,
	issue: number,
): DelegatedRow | null {
	const c = comments.find(
		(x) => hasLine(x.body, "Delegated decision", "") && idIn(x.body) === id,
	);
	return c
		? delegatedRow({ id, issue, comment: c.html_url, ...parseLists(c.body) })
		: null;
}
