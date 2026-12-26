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
import { isNativeRun, isTestFileWord, otherSuiteOf } from "./suite-launch.js";
import { pytestWorkersOf } from "./suite-queue.js";

const NAMED_RUN_LOG = ".named-run-peaks.jsonl";
// measured: none of 96 recorded runs fell over 300 MB short, the rung's margin; 10 runs charge 99 MB more for no more reach, #8574
const LAST_RUNS = 5;
// measured on 18,171 vitest runs: 3 fell over 300 MB short, the worst 368; 1 run let 16 through, the worst 916, #8574
const MIN_RUNS = 2;

const RUNS_PART_OF_ITS_FILES =
	/(?:^| )(?:-k|-x|-m(?! (?:pytest|unittest|coverage)(?: |$))|--(?:exitfirst|failfast|maxfail|lf|last-failed|sw|stepwise|co|collect-?only|deselect|ignore|ignore-glob|setup-only|setup-plan|test-name-pattern|test-skip-pattern|test-only|test-shard)(?=[ =]|$))|::/;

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

const filesTouched = ({ command, files }: NamedRun) => [
	...files,
	...command
		.split(" ")
		.filter((w) => w.includes("::") && isTestFileWord(w))
		.map((w) => w.split("::")[0] ?? w),
];

const SCRIPTS_OWN_COUNT = Number.POSITIVE_INFINITY;
const workersOf = (command: string) =>
	isNativeRun(command.split(" "))
		? Math.max(1, pytestWorkersOf(command))
		: SCRIPTS_OWN_COUNT;

const isUnittest = (command: string) =>
	otherSuiteOf(command.split(" "), () => []) === "unittest";

function namedRunPeakMb(
	rows: readonly PeakRow[],
	words: readonly string[],
	now: number,
): number | null {
	const asked = namedRunOf(words);
	const files = [...new Set(filesTouched(asked))];
	const workers = workersOf(asked.command);
	const readsFiles = files.length > 0 && !isUnittest(asked.command);
	const sizing = rows
		.filter(
			(r) =>
				Date.parse(r.at) >= now - WINDOW_MS &&
				(r.command === asked.command ||
					(readsFiles &&
						!RUNS_PART_OF_ITS_FILES.test(r.command) &&
						workersOf(r.command) >= workers)),
		)
		.map((r) => ({ peakMb: r.peakMb, files: filesTouched(r) }));
	const peakOver = (wanted: readonly string[]) => {
		const covering = sizing
			.filter((r) => wanted.every((f) => r.files.includes(f)))
			.slice(-LAST_RUNS);
		return covering.length < MIN_RUNS
			? null
			: Math.max(...covering.map((r) => r.peakMb));
	};
	const together = peakOver(files);
	if (together !== null) return together;
	const each = files.flatMap((f) => peakOver([f]) ?? []);
	return each.length > 0 && each.length === files.length
		? each.reduce((sum, mb) => sum + mb, 0)
		: null;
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
	return caps.length > 0 ? Math.min(...caps) : null; // ruling:R8574-1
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
			`the named-run record ${file} would not read — the run not charged its files' own peak (#8530): ${caught(e).message}`,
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
			`the gate-run record ${gateLog} would not read — its whole runs size no charge (#5802)`,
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
		log(`${read.why} — its whole runs size no charge (#8530)`);
	return null;
}

export const recordNamedRun = (
	file: string | null,
	words: readonly string[],
	reading: Reading,
): boolean =>
	appendRetained(file, { ...reading, ...namedRunOf(words) }, WINDOW_MS);
