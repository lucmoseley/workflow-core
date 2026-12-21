#!/usr/bin/env node
import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { idIn, ledgerPath, readLedgerLines } from "./lib/delegated-decision.js";
import {
	appendDelegated,
	type DelegatedRow,
	delegatedRow,
	readDelegated,
} from "./lib/delegated-ledger.mts";
import { gitOutcome } from "./lib/git.js";
import { worktreeRoot } from "./lib/host-root.js";
import { anchorIdsIn } from "./lib/ruling-anchor-token.mts";
import { parseTies } from "./lib/ruling-anchors.mts";
import { loadRegister } from "./lib/rulings.mts";
import { ANCHORS_REL, DELEGATED_REL, ID } from "./lib/rulings-paths.mts";
import { scriptPath } from "./lib/script-path.js";
import { readOwnComments, scriptIo } from "./lib/tracker-ops.js";

const USAGE = `usage: node ${scriptPath("backfill-delegated-ids.mts")} [--write]: gives every ruling:<id> anchor in the tree that the register does not hold its ${DELEGATED_REL} row, from the machine-local delegated-decision ledger, else from the issue comment carrying its \`- Id:\` line; it lists any id resolving in neither. Without --write it only prints.`;

export interface Found {
	rows: DelegatedRow[];
	unresolved: string[];
}

interface Sources {
	anchored: readonly string[];
	held: ReadonlySet<string>;
	markers: readonly Record<string, unknown>[];
	comment: (id: string, issue: number) => DelegatedRow | null;
}

const strings = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

function fromMarkers(
	markers: Sources["markers"],
	id: string,
): DelegatedRow | null {
	const m = markers.findLast((r) => r.id === id);
	if (!m || typeof m.comment !== "string" || !Number.isInteger(m.issue))
		return null;
	return delegatedRow({
		id,
		issue: m.issue as number,
		comment: m.comment,
		governs: strings(m.governs),
		supersedes: strings(m.supersedes),
	});
}

const issueOf = (id: string) => Number(/^R(\d+)-/.exec(id)?.[1] ?? Number.NaN);

export function findRows(src: Sources): Found {
	const rows: DelegatedRow[] = [];
	const unresolved: string[] = [];
	const wanted = [...new Set(src.anchored)]
		.filter((id) => ID.test(id) && !src.held.has(id))
		.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
	for (const id of wanted) {
		const issue = issueOf(id);
		const row =
			fromMarkers(src.markers, id) ??
			(Number.isInteger(issue) ? src.comment(id, issue) : null);
		if (row) rows.push(row);
		else unresolved.push(id);
	}
	return { rows, unresolved };
}

const listLine = (body: string, name: string): string[] => {
	const v = new RegExp(`^- ${name}: (.+)$`, "m").exec(body)?.[1]?.trim();
	return !v || v === "none" ? [] : v.split(/,\s*/);
};

export function rowFromComments(
	comments: readonly { body: string; html_url: string }[],
	id: string,
	issue: number,
): DelegatedRow | null {
	const c = comments.find(
		(x) => x.body.includes("**Delegated decision:**") && idIn(x.body) === id,
	);
	return c
		? delegatedRow({
				id,
				issue,
				comment: c.html_url,
				governs: listLine(c.body, "Governs"),
				supersedes: listLine(c.body, "Supersedes"),
			})
		: null;
}

function anchoredIds(root: string): string[] {
	const r = gitOutcome(["grep", "-h", "-I", "-E", "ruling:R[1-9]"], [1], root);
	if (!r.ok) throw new Error(`git grep failed: ${r.why}`);
	const ties = gitOutcome(["show", `:${ANCHORS_REL}`], [128], root);
	return [
		...r.out.split("\n").flatMap(anchorIdsIn),
		...parseTies(ties.ok ? ties.out : "").rows.flatMap((t) => t.ids),
	];
}

function main(): number {
	const io = scriptIo("backfill-delegated-ids");
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--write": "boolean" },
		max: 0,
	});
	if (typeof parsed === "number") return parsed;
	const write = parsed.flags["--write"] === true;
	const root = worktreeRoot();
	const held = new Set([
		...loadRegister(root).entries.map((e) => e.id),
		...readDelegated(root).rows.map((r) => r.id),
	]);
	const repo = io.trackerOrFail();
	const read = new Map<number, ReturnType<typeof readOwnComments>>();
	const found = findRows({
		anchored: anchoredIds(root),
		held,
		markers: readLedgerLines(ledgerPath()).lines as unknown as Record<
			string,
			unknown
		>[],
		comment: (id, issue) => {
			if (!read.has(issue)) read.set(issue, readOwnComments(repo, issue));
			return rowFromComments(read.get(issue) ?? [], id, issue);
		},
	});
	for (const row of found.rows) io.out(`${JSON.stringify(row)}\n`);
	if (write) for (const row of found.rows) appendDelegated(root, row);
	io.out(
		`${found.rows.length} row(s) ${write ? `appended to ${DELEGATED_REL}` : "found; --write appends them"}.\n`,
	);
	if (found.unresolved.length > 0) {
		io.out(
			`Resolving in neither the markers ledger nor an issue comment: ${found.unresolved.join(", ")}\n`,
		);
		return 1;
	}
	return 0;
}

if (import.meta.main)
	try {
		process.exitCode = main();
	} catch (e) {
		process.stderr.write(`backfill-delegated-ids: ${caught(e).message}\n`);
		process.exitCode = 1;
	}
