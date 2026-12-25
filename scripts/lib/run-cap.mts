import path from "node:path";
import { caught } from "./caught.js";
import { readGateRunsAt, wholeRunPeakMb } from "./gate-seat.js";
import { repoRoot } from "./git.js";
import type { RowOf } from "./json-shape.mts";
import { hasFields, isStrings } from "./json-shape.mts";
import { readJsonl } from "./jsonl.js";
import { readWholePeak, runRecordFile } from "./lander-run-record.js";
import { markersDir } from "./marker-root.js";
import { WINDOW_MS } from "./part-suite-peak.js";
import { appendRetained } from "./retained-jsonl.js";
import { isTestFileWord } from "./suite-launch.js";

const NAMED_RUN_LOG = ".named-run-peaks.jsonl";
// measured on 2,824 vitest runs: the highest of the last 5 fell at most 277 MB short, inside the rung's 300 MB margin, workflow-core#8530
const LAST_RUNS = 5;
// measured: 1 run fell up to 677 MB short, workflow-core#8530
const MIN_PASSES = 2;

interface NamedRun {
	command: string;
	files: string[];
}
interface Reading {
	at: string;
	session: string | null;
	peakMb: number;
	code: number;
}
export interface CapLogs {
	gateLog: string | null;
	landerLog: string | null;
	namedRunLog: string | null;
}
interface ReadAt {
	repo: string | null;
	now: number;
	log: (what: string) => void;
}

const PEAK_ROW = {
	at: "string",
	command: "string",
	peakMb: "number",
	code: "number",
} as const;
type PeakRow = RowOf<typeof PEAK_ROW> & { files: string[] };

const isPeakRow = (row: Record<string, unknown>): row is PeakRow =>
	hasFields(row, PEAK_ROW) && isStrings(row.files);

export function capLogPaths(): Omit<CapLogs, "gateLog"> {
	const canonical = repoRoot();
	return canonical
		? {
				landerLog: runRecordFile(canonical),
				namedRunLog: path.join(markersDir(canonical), NAMED_RUN_LOG),
			}
		: { landerLog: null, namedRunLog: null };
}

const isWholeFile = (word: string) =>
	isTestFileWord(word) && !word.includes("::");

const namedRunOf = (words: readonly string[]): NamedRun => ({
	command: words.filter((w) => !isWholeFile(w)).join(" "),
	files: words.filter(isWholeFile),
});

const withoutFilter = (words: readonly string[]) =>
	words
		.filter((w, i) => w !== "-k" && words[i - 1] !== "-k")
		.map((w) => (isTestFileWord(w) ? (w.split("::")[0] ?? w) : w));

function namedRunPeakMb(
	rows: readonly PeakRow[],
	words: readonly string[],
	now: number,
): number | null {
	const asked = [namedRunOf(words), namedRunOf(withoutFilter(words))];
	const covering = rows
		.filter(
			(r) =>
				Date.parse(r.at) >= now - WINDOW_MS &&
				asked.some(
					({ command, files }) =>
						r.command === command && files.every((f) => r.files.includes(f)),
				),
		)
		.slice(-LAST_RUNS);
	const passes = covering.filter((r) => r.code === 0);
	return passes.length < MIN_PASSES
		? null
		: Math.max(...covering.map((r) => r.peakMb));
}

export function readRunCapMb(
	named: readonly string[] | null,
	logs: CapLogs,
	at: ReadAt,
): number | null {
	const caps = [
		named === null ? null : readNamedPeak(named, logs.namedRunLog, at),
		readWholeCap(logs, at),
	].flatMap((mb) => mb ?? []);
	return caps.length > 0 ? Math.min(...caps) : null; // ruling:R8530-1
}

function readNamedPeak(
	words: readonly string[],
	file: string | null,
	{ now, log }: ReadAt,
): number | null {
	if (file === null) return null;
	try {
		const rows = (readJsonl(file)?.rows ?? []).filter(isPeakRow);
		return namedRunPeakMb(rows, words, now);
	} catch (e) {
		log(
			`the named-run record ${file} would not read — the run not charged its files' own peak (workflow-core#8530): ${caught(e).message}`,
		);
		return null;
	}
}

function readWholeCap(
	{ gateLog, landerLog }: CapLogs,
	{ repo, now, log }: ReadAt,
): number | null {
	const since = now - WINDOW_MS;
	const runs = readGateRunsAt(gateLog);
	if (runs === null)
		log(
			`the gate-run record ${gateLog} would not read — its whole runs size no charge (workflow-core#5802)`,
		);
	const gate = wholeRunPeakMb(
		(runs ?? []).filter((r) => Date.parse(r.at) >= since),
		repo,
	);
	const landed = readLanderPeak(landerLog, since, log);
	return gate === null || landed === null
		? (gate ?? landed)
		: Math.max(gate, landed);
}

function readLanderPeak(
	file: string | null,
	since: number,
	log: ReadAt["log"],
): number | null {
	if (file === null) return null;
	const read = readWholePeak(file, { since });
	if ("peakMb" in read) return read.peakMb;
	if (read.unreadable)
		log(`${read.why} — its whole runs size no charge (workflow-core#8530)`);
	return null;
}

export const recordNamedRun = (
	file: string | null,
	words: readonly string[],
	reading: Reading,
): boolean =>
	appendRetained(file, { ...reading, ...namedRunOf(words) }, WINDOW_MS);
