#!/usr/bin/env node
import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { CORE_DOCS } from "./lib/core-docs.js";
import { ledgerPath, readLedgerLines } from "./lib/delegated-decision.js";
import {
	appendDelegated,
	findRows,
	readDelegated,
	rowFromComments,
} from "./lib/delegated-ledger.mts";
import { gitOutcome } from "./lib/git.js";
import { INDEX_REV, readBlobText } from "./lib/git-blob-text.mts";
import { worktreeRoot } from "./lib/host-root.js";
import { objectsIn } from "./lib/json-shape.mts";
import { anchorIdsIn } from "./lib/ruling-anchor-token.mts";
import { parseTies } from "./lib/ruling-ties.mts";
import { loadRegister } from "./lib/rulings.mts";
import { readsAsElement, readWorkTree } from "./lib/rulings-cli.mts";
import { ANCHORS_REL, DELEGATED_REL } from "./lib/rulings-paths.mts";
import { scriptPath } from "./lib/script-path.js";
import {
	commentsOrNoneIfGone,
	readOwnComments,
	scriptIo,
} from "./lib/tracker-ops.js";

const USAGE = `usage: node ${scriptPath("backfill-delegated-ids.mts")} [--write]: gives every ruling:<id> anchor in the tree that the register does not hold its ${DELEGATED_REL} row, from the machine-local delegated-decision ledger, else from the issue comment carrying its \`- Id:\` line; it lists any id resolving in neither.`;

function readAnchoredIds(root: string): string[] {
	const r = gitOutcome(
		[
			"grep",
			"-h",
			"-I",
			"-E",
			"ruling:R[1-9]",
			"--",
			".",
			...CORE_DOCS.map((f: string) => `:!${f}`),
		],
		[1],
		root,
	);
	if (!r.ok) throw new Error(`git grep failed: ${r.why}`);
	return [
		...r.out.split("\n").flatMap(anchorIdsIn),
		...parseTies(readBlobText(INDEX_REV, ANCHORS_REL)).rows.flatMap(
			(t) => t.ids,
		),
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
	const tree = readWorkTree(root);
	if (typeof tree === "string") throw new Error(tree);
	const startsElement = readsAsElement(tree);
	const repo = io.trackerOrFail();
	const read = new Map<number, ReturnType<typeof readOwnComments>>();
	const found = findRows({
		anchored: readAnchoredIds(root),
		held,
		markers: objectsIn(readLedgerLines(ledgerPath()).lines),
		comment: (id, issue) => {
			if (!read.has(issue))
				read.set(
					issue,
					commentsOrNoneIfGone(() => readOwnComments(repo, issue)),
				);
			return rowFromComments(read.get(issue) ?? [], id, issue, startsElement);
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
