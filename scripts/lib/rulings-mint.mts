import fs from "node:fs";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { withDirLock } from "./dir-lock.js";
import { asObject } from "./json-shape.mts";
import { mintedFile } from "./rulings-paths.mts";
import type { Reserve } from "./rulings-write.mts";

function readMinted(file: string): Record<string, number> {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (e) {
		if (caught(e).code === "ENOENT") return {};
		throw e;
	}
	const rows = asObject(JSON.parse(text));
	if (!rows || !Object.values(rows).every(Number.isInteger))
		throw new Error(`${file} is not a map of ticket to last minted number`);
	return rows as Record<string, number>;
}

// #7823
export const reserveIds =
	(issue: number, root: string): Reserve =>
	(next, count) => {
		const file = mintedFile(root);
		return withDirLock(`${file}.dlock`, (held) => {
			if (!held)
				throw new Error(
					`${file} stayed locked by another session's mint; re-run`,
				);
			const rows = readMinted(file);
			const key = String(issue);
			const first = Math.max(next, (rows[key] ?? 0) + 1);
			rows[key] = first + count - 1;
			writeFileAtomic(file, `${JSON.stringify(rows, null, "\t")}\n`, {
				mkdir: true,
			});
			return first;
		});
	};
