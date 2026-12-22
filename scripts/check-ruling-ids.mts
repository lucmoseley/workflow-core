#!/usr/bin/env node

import { caught } from "./lib/caught.js";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { duplicateIds } from "./lib/delegated-ledger.mts";
import { INDEX_REV, readBlobText } from "./lib/git-blob-text.mts";
import { parseJsonl } from "./lib/jsonl.js";
import { DELEGATED_REL, REGISTER_REL } from "./lib/rulings-paths.mts";

const readStagedIds = (rel: string): string[] =>
	parseJsonl(readBlobText(INDEX_REV, rel)).entries.flatMap(({ row }) =>
		typeof row.id === "string" ? [row.id] : [],
	);

export const SPEC: CheckSpec = {
	name: "ruling-ids",
	usage: "node check-ruling-ids.mts [--json] [--warn]",
	run(ctx) {
		let twice: string[];
		try {
			twice = duplicateIds([
				...readStagedIds(REGISTER_REL),
				...readStagedIds(DELEGATED_REL),
			]);
		} catch (e) {
			return ctx.broken(caught(e).message);
		}
		if (twice.length === 0)
			return {
				okLine: `no id is held twice across the staged ${REGISTER_REL} and ${DELEGATED_REL}.`,
			};
		for (const id of twice) {
			const line = `${id} is minted twice across ${REGISTER_REL} and ${DELEGATED_REL}: re-record the later one, which mints the next free id, and re-anchor its lines`;
			ctx.fail("RULING-ID-TWICE", line, { key: `RULING-ID-TWICE ${id}` });
			ctx.say(line);
		}
		return { noun: "id(s) held twice", count: twice.length };
	},
};

if (import.meta.main) runCheck(SPEC);
