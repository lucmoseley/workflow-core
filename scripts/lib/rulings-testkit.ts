import fs from "node:fs";
import path from "node:path";
import { mkScratchDir } from "./git-fixture.ts";
import { loadRegister, type Register } from "./rulings.mts";
import { DELEGATED_REL } from "./rulings-paths.mts";

export type Row = Record<string, unknown>;

export const buildEntry = (id: string, over: Row = {}): Row => ({
	id,
	statement: `statement of ${id}`,
	wordsKind: "founder-words",
	source: "acme/widgets#1 Q1 (A)",
	date: "2026-12-01",
	governs: [],
	keys: [],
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

export const buildDelegatedRow = (id: string, supersedes?: string[]): string =>
	JSON.stringify({
		id,
		issue: Number(id.slice(1).split("-")[0]),
		comment: `https://github.com/acme/widgets/issues/1#issuecomment-${id}`,
		governs: ["a.js"],
		...(supersedes ? { supersedes } : {}),
	});

export function writeDelegated(root: string, rows: readonly string[]): void {
	const at = path.join(root, DELEGATED_REL);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, `${rows.join("\n")}\n`);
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
