#!/usr/bin/env node

import { caught } from "./lib/caught.js";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { repeatedIds } from "./lib/delegated-ledger.mts";
import { INDEX_REV, readBlobText } from "./lib/git-blob-text.mts";
import { parseJsonl } from "./lib/jsonl.js";
import { DELEGATED_REL, REGISTER_REL } from "./lib/rulings-paths.mts";

function readStagedLedger(rel: string) {
	const text = readBlobText(INDEX_REV, rel);
	const lines = text.split("\n");
	const { entries, bad } = parseJsonl(text);
	return {
		held: entries.flatMap(({ row, line }) =>
			typeof row.id === "string"
				? [{ id: row.id, text: lines[line - 1] ?? "" }]
				: [],
		),
		unparsed: bad.map((n) => `${rel} line ${n}`),
	};
}

export const SPEC: CheckSpec = {
	name: "ruling-ids",
	usage: "node check-ruling-ids.mts [--json] [--warn]",
	run(ctx) {
		let ledgers: ReturnType<typeof readStagedLedger>[];
		try {
			ledgers = [REGISTER_REL, DELEGATED_REL].map(readStagedLedger);
		} catch (e) {
			return ctx.broken(caught(e).message);
		}
		const { minted, copied } = repeatedIds(ledgers.flatMap((l) => l.held));
		const unparsed = ledgers.flatMap((l) => l.unparsed);
		if (minted.length === 0 && copied.length === 0 && unparsed.length === 0)
			return {
				okLine: `no id is held twice across the staged ${REGISTER_REL} and ${DELEGATED_REL}.`,
			};
		for (const at of unparsed) {
			const line = `${at}: not a JSON object. Delete the line if a merge left a conflict marker there, else repair the row`;
			ctx.fail("RULING-ROW-UNPARSED", line, {
				key: `RULING-ROW-UNPARSED ${at}`,
			});
			ctx.say(line);
		}
		for (const id of copied) {
			const line = `${id}'s row is held twice, both copies the same: delete one, and keep the id`;
			ctx.fail("RULING-ROW-TWICE", line, { key: `RULING-ROW-TWICE ${id}` });
			ctx.say(line);
		}
		for (const id of minted) {
			const line = `${id} is minted twice across ${REGISTER_REL} and ${DELEGATED_REL}: re-record the later one, which mints the next free id, and re-anchor its lines`;
			ctx.fail("RULING-ID-TWICE", line, { key: `RULING-ID-TWICE ${id}` });
			ctx.say(line);
		}
		return {
			noun: "ruling ledger fault(s)",
			count: unparsed.length + copied.length + minted.length,
		};
	},
};

if (import.meta.main) runCheck(SPEC);
