import fs from "node:fs";
import path from "node:path";
import { orFallback } from "./caught.js";
import { isStrings } from "./json-shape.mts";
import { readJsonlRecord } from "./jsonl-record.mts";
import { refillPath } from "./refill-dir.js";

export interface ScopeChange {
	at: string;
	source: string;
	before: string[] | null;
	after: string[];
}

export const scopeRecordPath = () => refillPath(".refill-scope-changes.jsonl");

const buildMovedRoots = ({
	before,
	after,
}: Omit<ScopeChange, "at" | "source">) => {
	const was = before ?? [];
	return {
		ticked: after.filter((r) => !was.includes(r)),
		unticked: was.filter((r) => !after.includes(r)),
	};
};

export function buildScopeChange(
	before: string[] | null,
	after: string[],
	source: string,
	at: number,
): ScopeChange | null {
	const { ticked, unticked } = buildMovedRoots({ before, after });
	return before !== null && ticked.length + unticked.length === 0
		? null
		: { at: new Date(at).toISOString(), source, before, after };
}

const buildRootList = (roots: string[]) => `[${roots.join(", ")}]`;

export function buildScopeChangeLine(change: ScopeChange): string {
	const { ticked, unticked } = buildMovedRoots(change);
	const moves = [
		...(ticked.length > 0 ? [`ticked ${ticked.join(", ")}`] : []),
		...(unticked.length > 0 ? [`unticked ${unticked.join(", ")}`] : []),
	];
	const from = change.before === null ? "unread" : buildRootList(change.before);
	return `scope change by ${change.source}: ${moves.join("; ") || "repos set"}; repos before ${from}, after ${buildRootList(change.after)}`;
}

export function appendScopeChange(change: ScopeChange): boolean {
	const file = scopeRecordPath();
	return orFallback(() => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, `${JSON.stringify(change)}\n`);
		return true;
	}, false);
}

const isScopeChange = (
	row: Record<string, unknown>,
): row is Record<string, unknown> & ScopeChange =>
	typeof row.at === "string" &&
	typeof row.source === "string" &&
	isStrings(row.after) &&
	(row.before === null || isStrings(row.before));

export function readScopeChanges(): ScopeChange[] | null {
	const rows = readJsonlRecord(scopeRecordPath());
	return rows === null ? null : rows.filter(isScopeChange);
}

function lastMoveOf(changes: ScopeChange[], roots: string[]) {
	for (const change of [...changes].reverse()) {
		const { ticked, unticked } = buildMovedRoots(change);
		if (roots.some((r) => unticked.includes(r)))
			return { change, ticked: false };
		if (roots.some((r) => ticked.includes(r))) return { change, ticked: true };
	}
	return null;
}

export function buildServedSince(
	changes: ScopeChange[] | null,
	root: string,
): string | null {
	const rows = changes ?? [];
	const start = rows.findLastIndex((c) => !c.after.includes(root)) + 1;
	const first = rows.at(start);
	if (first === undefined) return null;
	const wasUnserved = start > 0 || first.before?.includes(root) === false;
	return wasUnserved ? first.at : null;
}

export function buildUntickText(
	changes: ScopeChange[] | null,
	roots: string[],
): string | null {
	if (changes === null) return `${scopeRecordPath()} would not read`;
	const last = lastMoveOf(changes, roots);
	if (last === null) return "no scope change on record";
	return last.ticked
		? null
		: `unticked ${last.change.at.slice(0, 16)}Z by ${last.change.source}`;
}
