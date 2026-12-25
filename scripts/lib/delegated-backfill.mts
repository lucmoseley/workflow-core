import { idIn, parseLists } from "./delegated-decision.js";
import { type DelegatedRow, delegatedRow } from "./delegated-ledger.mts";
import type { WorkTree } from "./governs-list.mts";
import { stringMembers } from "./json-shape.mts";
import { hasLine } from "./marker-line.js";
import { ID, parseMintedId } from "./rulings-paths.mts";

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

export function rowFromComments(
	comments: readonly { body: string; html_url: string }[],
	id: string,
	issue: number,
	tree: WorkTree,
): DelegatedRow | null {
	const c = comments.find(
		(x) => hasLine(x.body, "Delegated decision", "") && idIn(x.body) === id,
	);
	return c
		? delegatedRow({
				id,
				issue,
				comment: c.html_url,
				...parseLists(c.body, tree),
			})
		: null;
}
