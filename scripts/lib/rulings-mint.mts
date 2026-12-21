import fs from "node:fs";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { readDelegated } from "./delegated-ledger.mts";
import { withDirLock } from "./dir-lock.js";
import { asObject } from "./json-shape.mts";
import { loadRegister } from "./rulings.mts";
import { mintedFile, mintedId } from "./rulings-paths.mts";
import { parseRetired } from "./rulings-retired.mts";
import {
	nextAfter,
	nextNumber,
	type Reserve,
	readTexts,
} from "./rulings-write.mts";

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

const readDelegatedTaken = (root: string): string[] =>
	readDelegated(root).rows.flatMap((r) => [r.id, ...(r.supersedes ?? [])]);

export const reserveIds =
	(issue: number, root: string, posted: readonly string[] = []): Reserve =>
	(next, count) => {
		const floor = Math.max(
			next,
			nextAfter([...readDelegatedTaken(root), ...posted], issue),
		);
		const file = mintedFile(root);
		return withDirLock(`${file}.dlock`, (held) => {
			if (!held)
				throw new Error(
					`${file} stayed locked by another session's mint; re-run`,
				);
			const rows = readMinted(file);
			const key = String(issue);
			const first = Math.max(floor, (rows[key] ?? 0) + 1);
			rows[key] = first + count - 1;
			writeFileAtomic(file, `${JSON.stringify(rows, null, "\t")}\n`, {
				mkdir: true,
			});
			return first;
		});
	};

export const mintOne = (
	issue: number,
	root: string,
	posted: readonly string[] = [],
): string =>
	mintedId(
		issue,
		reserveIds(
			issue,
			root,
			posted,
		)(
			nextNumber(
				loadRegister(root),
				parseRetired(readTexts(root).retired),
				issue,
			),
			1,
		),
	);
