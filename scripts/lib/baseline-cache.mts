import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { ignoreFailure, orFallback } from "./caught.js";
import type { Outcome } from "./check.js";
import { gitCommonDir } from "./git.js";
import { asObject } from "./json-shape.mts";

// guess, workflow-core#6226
const ENTRY_LIMIT = 32;

const ENTRY_EXT = ".json";

interface Side {
	outcome: Outcome;
	summary: string;
	envelope: Record<string, unknown>;
}

function baselineCacheDir(): string | null {
	const common = gitCommonDir(process.cwd());
	return common && path.join(common, "workflow-core", "baseline-cache");
}

const entryName = (parts: unknown): string =>
	crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex") +
	ENTRY_EXT;

function readEntry(
	dir: string,
	parts: unknown,
	isOutcome: (v: unknown) => v is Outcome,
): Side | undefined {
	const raw: unknown = orFallback(
		(): unknown =>
			JSON.parse(fs.readFileSync(path.join(dir, entryName(parts)), "utf8")),
		undefined,
	);
	const entry = asObject(raw);
	const envelope = asObject(entry?.envelope);
	if (
		!entry ||
		!envelope ||
		JSON.stringify(entry.key) !== JSON.stringify(parts) ||
		!isOutcome(entry.outcome) ||
		typeof entry.summary !== "string"
	)
		return;
	return { outcome: entry.outcome, summary: entry.summary, envelope };
}

function writeEntry(dir: string, parts: unknown, side: Side): void {
	ignoreFailure(() => {
		writeFileAtomic(
			path.join(dir, entryName(parts)),
			JSON.stringify({ key: parts, ...side }),
			{ mkdir: true },
		);
		evictOldest(dir);
	});
}

function evictOldest(dir: string): void {
	const entries = fs
		.readdirSync(dir)
		.filter((n) => n.endsWith(ENTRY_EXT))
		.flatMap((n) => {
			const file = path.join(dir, n);
			return orFallback(
				() => [{ file, mtimeMs: fs.statSync(file).mtimeMs }],
				[],
			);
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	for (const { file } of entries.slice(ENTRY_LIMIT))
		ignoreFailure(() => fs.rmSync(file, { force: true }));
}

export function cachedBaseline(
	parts: unknown,
	isOutcome: (v: unknown) => v is Outcome,
	read: () => Side,
): Side {
	const dir = baselineCacheDir();
	if (dir === null) return read();
	const hit = readEntry(dir, parts, isOutcome);
	if (hit) return hit;
	const side = read();
	if (side.outcome !== "BROKEN" && side.outcome !== "SKIP")
		writeEntry(dir, parts, side);
	return side;
}
