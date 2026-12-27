import fs from "node:fs";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { parseIds } from "./delegated-decision.js";
import { readDelegated } from "./delegated-ledger.mts";
import { withDirLock } from "./dir-lock.js";
import { parseErrLine } from "./gh.js";
import { readIssueComments } from "./issue-comments.mts";
import { asObject } from "./json-shape.mts";
import { loadRegister } from "./rulings.mts";
import { mintedFile, mintedId } from "./rulings-paths.mts";
import { raiseMarks, readRetired } from "./rulings-retired.mts";
import { nextNumber, type Reserve } from "./rulings-write.mts";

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

function readPostedIds(repo: string, issue: number): string[] {
	try {
		return readIssueComments(repo, issue).flatMap((c) => parseIds(c.body));
	} catch (e) {
		throw new Error(
			`#${issue}'s posted ids were not read (${parseErrLine(e)}); re-run`,
			{ cause: e },
		);
	}
}

const reserveIds =
	(issue: number, root: string, posted: readonly string[]): Reserve =>
	(next, count) => {
		const taken = raiseMarks({}, [...readDelegatedTaken(root), ...posted]);
		const floor = Math.max(next, (taken[String(issue)] ?? 0) + 1);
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
	posted: readonly string[],
): string =>
	mintedId(
		issue,
		reserveIds(
			issue,
			root,
			posted,
		)(nextNumber(loadRegister(root), readRetired(root), issue), 1),
	);

export const reservePastPostedIds =
	(issue: number, root: string, readRepo: () => string): Reserve =>
	(next, count) =>
		reserveIds(issue, root, readPostedIds(readRepo(), issue))(next, count);
