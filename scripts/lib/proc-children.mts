import fs from "node:fs";
import { REAL_PROC } from "./proc-root.mts";
import { parentInFields, readStatFields } from "./proc-stat.js";

export function readChildPids(): string[] | null {
	let entries: string[];
	try {
		entries = fs.readdirSync(REAL_PROC);
	} catch {
		return null;
	}
	return entries.filter(
		(e) =>
			/^\d+$/.test(e) &&
			parentInFields(readStatFields(e, REAL_PROC)) === process.pid,
	);
}
