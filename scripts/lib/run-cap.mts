import os from "node:os";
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
import { WHOLE_SUITE_WORKERS } from "./suite-bounded.js";
import { isTestFileWord, otherSuiteOf } from "./suite-launch.js";
import { pytestWorkersOf } from "./suite-queue.js";

const NAMED_RUN_LOG = ".named-run-peaks.jsonl";
// measured on 408 runs: 10 charges a mean 23 MB more for no less shortfall, and 1 lets 3 runs over 300 MB short against 1, workflow-core#8673
const LAST_RUNS = 5;
// measured on 408 runs: a lone passed run leaves 162 charged over 1,000 MB high against 193, none more short; a lone red one added a 646 MB shortfall, workflow-core#8673
const RUNS_UNLESS_PASSED = 2;

const SELECTS_TESTS =
	/(?:^| )(?:-[bfhlqsvVx]*(?:k|m(?! (?:pytest|unittest|coverage)(?: |$)))|--(?:lf|last-failed|co|collect-?only|deselect|ignore|ignore-glob|setup-only|setup-plan|test-name-pattern|test-skip-pattern|test-only|test-shard)(?=[ =]|$))|::/;
const PYTHON_WORD = /(?:^|\/)(?:python[\d.]*|coverage)$/;
const WHOLE_FILE_PYTHON_WORDS = new Set(
	"-m unittest coverage run -v --verbose -q --quiet -b --buffer -u -B".split(
		" ",
	),
);
const STOPS_AT_A_FAILURE =
	/(?:^| )(?:-[bhlqsvV]*[xf]|--(?:exitfirst|failfast|maxfail|sw|stepwise)(?=[ =]|$))/;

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

const filesNamed = ({ command, files }: NamedRun) => [
	...files,
	...command
		.split(" ")
		.filter((w) => w.includes("::") && isTestFileWord(w))
		.map((w) => w.slice(0, w.indexOf("::"))),
];

const nativeSuiteOf = ({ command, files }: NamedRun) =>
	otherSuiteOf([...command.split(" "), ...files], () => []);

const nodeWorkersOf = (command: string) =>
	Number(/ --test-concurrency[= ](\d+)/.exec(command)?.[1]) ||
	Math.max(1, os.availableParallelism() - 1);

function workersOf(run: NamedRun): number {
	const suite = nativeSuiteOf(run);
	if (suite === null) return WHOLE_SUITE_WORKERS;
	return suite === "node-test"
		? nodeWorkersOf(run.command)
		: Math.max(1, pytestWorkersOf(run.command));
}

const isSizedByFiles = (run: NamedRun) => {
	const suite = nativeSuiteOf(run);
	return suite !== null && suite !== "unittest" && filesNamed(run).length > 0;
};

function isMaybeNarrowed(command: string): boolean {
	if (SELECTS_TESTS.test(command)) return true;
	if (/pytest|py\.test/.test(command)) return false;
	const words = command.split(" ");
	const at = words.findIndex((w) => PYTHON_WORD.test(w));
	return (
		at >= 0 && words.slice(at + 1).some((w) => !WHOLE_FILE_PYTHON_WORDS.has(w))
	);
}

const ranItsTests = ({ command, code }: PeakRow) =>
	code === 0 || (code === 1 && !STOPS_AT_A_FAILURE.test(command));

const withoutFilter = (words: readonly string[]) =>
	words.filter((w, i) => w !== "-k" && words[i - 1] !== "-k");

function highestOfLast(
	runs: readonly { peakMb: number; passed: boolean }[],
): number | null {
	const last = runs.slice(-LAST_RUNS);
	return last.length >= RUNS_UNLESS_PASSED || last[0]?.passed // ruling:R8673-1
		? Math.max(...last.map((r) => r.peakMb))
		: null;
}

function namedRunPeakMb(
	rows: readonly PeakRow[],
	words: readonly string[],
	now: number,
): number | null {
	const asked = namedRunOf(words);
	const commands = [asked.command, namedRunOf(withoutFilter(words)).command];
	const files = [...new Set(filesNamed(asked))];
	const workers = workersOf(asked);
	const sizedByFiles = isSizedByFiles(asked);
	const sizing = rows
		.filter(
			(r) =>
				Date.parse(r.at) >= now - WINDOW_MS &&
				ranItsTests(r) &&
				(commands.includes(r.command) ||
					(sizedByFiles &&
						!isMaybeNarrowed(r.command) &&
						workersOf(r) >= workers)),
		)
		.map((r) => ({
			peakMb: r.peakMb,
			passed: r.code === 0,
			files: new Set(filesNamed(r)),
		}));
	const peakOver = (wanted: readonly string[]) => {
		const covering = sizing.filter((r) => wanted.every((f) => r.files.has(f)));
		return (
			highestOfLast(covering.filter((r) => r.files.size === wanted.length)) ??
			highestOfLast(covering)
		);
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
	return caps.length > 0 ? Math.min(...caps) : null; // ruling:R8673-1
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
