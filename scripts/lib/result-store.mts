import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { ignoreFailure, orFallback } from "./caught.js";
import { gitCommonDir } from "./git.js";
import { asObject } from "./json-shape.mts";
import { noop } from "./noop.js";

const ENTRY_EXT = ".json";

// measured 2026-12-22, workflow-core#8470: a week of main holds 1,142 commits touching scripts/, and one commit's reader map is 61 KB
export const COMMITS_KEPT = 1500;

// guess, workflow-core#8470: the share cleared at once, so a full store is not sorted on every write
const CLEARED_SHARE = 0.1;

interface ResultStore {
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

const commonDirs = new Map<string, string | null>();

function readCommonDir(cwd: string): string | null {
	const held = commonDirs.get(cwd);
	if (held !== undefined) return held;
	const common = gitCommonDir(cwd);
	commonDirs.set(cwd, common);
	return common;
}

export function openResultStore(
	cwd: string,
	name: string,
	limit: number,
): ResultStore {
	const common = readCommonDir(cwd);
	if (common === null) return NO_STORE;
	const dir = path.join(common, "workflow-core", name);
	const fileOf = (key: unknown) => path.join(dir, hashOf(key) + ENTRY_EXT);
	return {
		read: (key) => {
			const file = fileOf(key);
			const entry = orFallback(
				() => asObject(JSON.parse(fs.readFileSync(file, "utf8"))),
				null,
			);
			if (JSON.stringify(entry?.key) !== JSON.stringify(key)) return;
			const now = new Date();
			ignoreFailure(() => fs.utimesSync(file, now, now));
			return entry?.value;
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
