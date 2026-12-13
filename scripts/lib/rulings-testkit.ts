import fs from "node:fs";
import path from "node:path";
import { mkScratchDir } from "./git-fixture.ts";
import { loadRegister, type Register } from "./rulings.mts";

export type Row = Record<string, unknown>;

export const buildEntry = (id: string, over: Row = {}): Row => ({
	id,
	kind: "ruling",
	class: "binding",
	statement: `statement of ${id}`,
	wordsKind: "founder-words",
	source: "acme/widgets#1 Q1 (A)",
	date: "2026-12-01",
	governs: [],
	keys: [],
	status: "in-force",
	...over,
});

export const buildDelegated = (id: string, over: Row = {}): Row =>
	buildEntry(id, {
		kind: "delegated",
		class: "evidence",
		wordsKind: undefined,
		...over,
	});

export function writeRegister(
	root: string,
	rows: readonly (Row | string)[],
	keys?: object,
): void {
	const dir = path.join(root, ".claude", "rulings");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "register.jsonl"),
		rows
			.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`)
			.join(""),
	);
	if (keys) fs.writeFileSync(path.join(dir, "keys.json"), JSON.stringify(keys));
}

export function buildRegister(
	rows: readonly (Row | string)[],
	keys: object,
): Register {
	const root = mkScratchDir("rulings-");
	try {
		writeRegister(root, rows, keys);
		return loadRegister(root);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

export function guardRegister(hooks: string): void {
	const check = path.resolve(__dirname, "..", "check-rulings-trailer.mts");
	fs.writeFileSync(
		path.join(hooks, "commit-msg"),
		`#!/bin/sh\nexec "${process.execPath}" "${check}" "$1"\n`,
		{ mode: 0o755 },
	);
}
