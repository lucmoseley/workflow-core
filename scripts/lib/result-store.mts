import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { ignoreFailure, orFallback } from "./caught.js";
import { gitCommonDir } from "./git.js";
import { asObject } from "./json-shape.mts";
import { noop } from "./noop.js";

const ENTRY_EXT = ".json";

// guess, #8470: the share cleared at once, so a full store is not listed and sorted on every write
const CLEARED_SHARE = 0.1;

export interface ResultStore {
	read: (key: unknown) => unknown;
	write: (key: unknown, value: unknown) => void;
}

export const hashOf = (value: unknown): string =>
	crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

function evictOldest(dir: string, limit: number): void {
	const names = fs.readdirSync(dir).filter((n) => n.endsWith(ENTRY_EXT));
	if (names.length <= limit) return;
	const entries = names
		.flatMap((n) => {
			const file = path.join(dir, n);
			return orFallback(
				() => [{ file, mtimeMs: fs.statSync(file).mtimeMs }],
				[],
			);
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	for (const { file } of entries.slice(
		limit - Math.floor(limit * CLEARED_SHARE),
	))
		ignoreFailure(() => fs.rmSync(file, { force: true }));
}

const NO_STORE: ResultStore = { read: () => undefined, write: noop };

export function openResultStore(
	cwd: string,
	name: string,
	limit: number,
): ResultStore {
	const common = gitCommonDir(cwd);
	if (common === null) return NO_STORE;
	const dir = path.join(common, "workflow-core", name);
	const fileOf = (key: unknown) => path.join(dir, hashOf(key) + ENTRY_EXT);
	return {
		read: (key) => {
			const entry = orFallback(
				() => asObject(JSON.parse(fs.readFileSync(fileOf(key), "utf8"))),
				null,
			);
			return JSON.stringify(entry?.key) === JSON.stringify(key)
				? entry?.value
				: undefined;
		},
		write: (key, value) =>
			ignoreFailure(() => {
				writeFileAtomic(fileOf(key), JSON.stringify({ key, value }), {
					mkdir: true,
				});
				evictOldest(dir, limit);
			}),
	};
}
