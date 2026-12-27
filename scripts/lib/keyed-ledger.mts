import fs from "node:fs";
import { writeFileAtomic } from "./atomic-write.js";
import { ignoreFailure } from "./caught.js";
import { withDirLock } from "./dir-lock.js";
import { asObject } from "./json-shape.mts";

export interface Ledger<R> {
	file: string;
	isRow: (v: unknown) => v is R;
	keyOf: (row: R) => string;
	mkdir: boolean;
}

const lockOf = (file: string) => `${file}.dlock`;

export function readLedger<R>({ file, isRow }: Ledger<R>): Record<string, R> {
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return {};
	}
	const rows: Record<string, R> = {};
	for (const [key, row] of Object.entries(asObject(raw) ?? {}))
		if (isRow(row)) rows[key] = row;
	return rows;
}

// workflow-core#7540
export function updateLedger<R>(
	ledger: Ledger<R>,
	build: (rows: Record<string, R>) => R,
): R {
	const merge = () => {
		const rows = readLedger(ledger);
		const row = build(rows);
		rows[ledger.keyOf(row)] = row;
		ignoreFailure(() =>
			writeFileAtomic(ledger.file, `${JSON.stringify(rows, null, "\t")}\n`, {
				mkdir: ledger.mkdir,
			}),
		);
		return row;
	};
	let started = false;
	let landed: { row: R } | undefined;
	try {
		return withDirLock(lockOf(ledger.file), () => {
			started = true;
			landed = { row: merge() };
			return landed.row;
		});
	} catch (e) {
		if (!started) return merge();
		if (landed) return landed.row;
		throw e;
	}
}

// workflow-core#7730
export function closeLedgerRow<R extends { startedAt: string }>(
	ledger: Ledger<R>,
	closed: R,
): R {
	return updateLedger(ledger, (rows) => {
		const current = rows[ledger.keyOf(closed)];
		return current && current.startedAt !== closed.startedAt ? current : closed;
	});
}
