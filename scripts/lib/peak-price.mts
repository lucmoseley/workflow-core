import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./git.js";
import { markersDir } from "./marker-root.js";
import { MIN_SAMPLES, p99Of, WINDOW_MS } from "./part-suite-peak.js";

// measured 0.18% of cold TypeScript 7 runs over the 7-day p99 plus 50 MB, workflow-core#7340
const MARGIN_MB = 50;

export const isInPeakWindow = (row: { at: string }, now: number) => {
	const at = Date.parse(row.at);
	return at >= now - WINDOW_MS && at <= now;
};

export const pricedPeakMb = (
	peaks: readonly number[],
	seedMb: number,
): number =>
	peaks.length >= MIN_SAMPLES
		? p99Of([...peaks]) + MARGIN_MB
		: Math.max(seedMb, ...peaks.map((mb) => mb + MARGIN_MB));

export function openPeakLog<Row>(
	name: string,
	readRows: (file: string) => readonly Row[],
) {
	const paths = new Map<string, string | null>();
	let cached: { file: string; stamp: string; rows: readonly Row[] } | null =
		null;
	const pathOf = (root: string): string | null => {
		const known = paths.get(root);
		if (known !== undefined) return known;
		const canonical = repoRoot(root);
		const file = canonical ? path.join(markersDir(canonical), name) : null;
		paths.set(root, file);
		return file;
	};
	const rowsOf = (root: string): readonly Row[] => {
		const file = pathOf(root);
		if (file === null) return [];
		try {
			const { mtimeMs, size } = fs.statSync(file);
			const stamp = `${mtimeMs}:${size}`;
			if (cached?.file === file && cached.stamp === stamp) return cached.rows;
			const rows = readRows(file);
			cached = { file, stamp, rows };
			return rows;
		} catch {
			return [];
		}
	};
	return { pathOf, rowsOf };
}
