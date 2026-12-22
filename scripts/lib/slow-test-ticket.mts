import type { FileTime } from "./file-ci-time.js";
import { scriptCommand } from "./script-path.js";
import { buildStandaloneLine } from "./standalone-line.js";
import { FILE_BUDGET_MS, FILE_LIMIT_MS } from "./suite-ceiling.js";

export const TITLE = "Test files over their speed budget";

export const BUDGET = `${FILE_BUDGET_MS / 1000} s`;
const LIMIT = `${FILE_LIMIT_MS / 1000} s`;

const secs = (s: number) => `${Math.round(s)} s`;

const overLimit = (f: FileTime) => f.medianSeconds * 1000 > FILE_LIMIT_MS;

const REASON_LINE = /^(?:- )?\*\*Needs its time:\*\* `([^`]+)` — (\S.*)$/gm;
const REASON_FORMAT =
	"**Needs its time:** `<path from the repo root>` — <reason>";

export interface ExcusedFile extends FileTime {
	reason: string;
}

export const readReasons = (
	oldestFirst: readonly string[],
): Map<string, string> =>
	new Map(
		oldestFirst.flatMap((body) =>
			[...body.matchAll(REASON_LINE)].map(
				([, file = "", reason = ""]) => [file, reason.trim()] as const,
			),
		),
	);

export function splitByReason(
	over: readonly FileTime[],
	reasons: ReadonlyMap<string, string>,
	isInTree: (file: string) => boolean,
): { toCut: FileTime[]; excused: ExcusedFile[] } {
	const toCut: FileTime[] = [];
	const excused: ExcusedFile[] = [];
	for (const f of over) {
		const reason = reasons.get(f.file);
		if (reason === undefined || overLimit(f) || !isInTree(f.file))
			toCut.push(f);
		else excused.push({ ...f, reason });
	}
	return { toCut, excused };
}

export function buildBody({
	toCut,
	excused,
	runs,
	sweepsJudged,
}: {
	toCut: FileTime[];
	excused: ExcusedFile[];
	runs: string[];
	sweepsJudged: number;
}): string {
	const window = runs.slice(0, sweepsJudged).join(", ");
	return [
		"Filed automatically by `scripts/report-slow-test-files.mts`. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`The one ticket for every test file whose median CI time over its last ${sweepsJudged} sweeps (latest ${window}) is over the ${BUDGET} per-file budget (base §X8 (5)).`,
		"",
		`${toCut.length} file(s) to cut, slowest first; ${toCut.filter(overLimit).length} over the ${LIMIT} per-file limit, which holds the scheduled sweep red (#4293):`,
		"",
		...toCut.map(
			(f) =>
				`- ${secs(f.medianSeconds)}${overLimit(f) ? ` **over ${LIMIT}**` : ""} — \`${f.file}\` (${f.readings.map((r) => `${secs(r.seconds)} in run ${r.run}`).join(", ")})`,
		),
		"",
		...(excused.length > 0
			? [
					"## Files with a stated reason",
					"",
					"Not to be cut, and none of them keeps this issue open:",
					"",
					...excused.map(
						(f) => `- ${secs(f.medianSeconds)} — \`${f.file}\`: ${f.reason}`,
					),
					"",
				]
			: []),
		"## What to do",
		"",
		"Cut the slowest file first, profiled first (#4290), or state in a comment here why it needs the time, one line per file, in exactly this form:",
		"",
		"```",
		REASON_FORMAT,
		"```",
		"",
		`A file's newest line counts. A file over ${LIMIT} is listed for cutting whatever its reason. Re-read the list with \`${scriptCommand("report-slow-test-files.mts")} --dry-run\`. The next reading closes this issue once every file over ${BUDGET} has a reason.`,
		"",
		buildStandaloneLine("the per-file test-speed budgets (#1797, #4283)."),
	].join("\n");
}
