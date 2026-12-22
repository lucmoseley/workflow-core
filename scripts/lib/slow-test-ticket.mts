import type { FileTime } from "./file-ci-time.js";
import { buildLineRe } from "./marker-line.js";
import { requiredGroup } from "./regex-group.mts";
import { scriptCommand } from "./script-path.js";
import { buildStandaloneLine } from "./standalone-line.js";
import { FILE_BUDGET_MS, FILE_LIMIT_MS } from "./suite-ceiling.js";

export const TITLE = "Test files over their speed budget";

export const BUDGET = `${FILE_BUDGET_MS / 1000} s`;
const LIMIT = `${FILE_LIMIT_MS / 1000} s`;

const secs = (s: number) => `${Math.round(s)} s`;

const overLimit = (f: FileTime) => f.medianSeconds * 1000 > FILE_LIMIT_MS;

const REASON_MARKER = "Needs its time";
const REASON_LINE = buildLineRe(
	REASON_MARKER,
	"`([^`\\n]+)` — (\\S.*)$",
	"gm",
	"(?:[-*+][ \\t]+)?",
);
const REASON_FORMAT = `**${REASON_MARKER}:** \`<path from the repo root>\` — <reason>`;

interface ExcusedFile extends FileTime {
	reason: string;
}

const LISTED_LINE = /^- (?:\d+ s(?: \*\*over \d+ s\*\*)? — )?`([^`\n]+)`/gm;

export const parseListed = (body: string): string[] =>
	[...body.matchAll(LISTED_LINE)].map((m) => requiredGroup(m, 1, LISTED_LINE));

export const parseReasons = (
	oldestFirst: readonly string[],
): Map<string, string> =>
	new Map(
		oldestFirst.flatMap((body) =>
			[...body.matchAll(REASON_LINE)].map(
				(m) =>
					[
						requiredGroup(m, 1, REASON_LINE),
						requiredGroup(m, 2, REASON_LINE).trim(),
					] as const,
			),
		),
	);

export function splitByReason(
	over: readonly FileTime[],
	reasons: ReadonlyMap<string, string>,
): { toCut: FileTime[]; excused: ExcusedFile[] } {
	const toCut: FileTime[] = [];
	const excused: ExcusedFile[] = [];
	for (const f of over) {
		const reason = reasons.get(f.file);
		if (reason === undefined || overLimit(f)) toCut.push(f);
		else excused.push({ ...f, reason });
	}
	return { toCut, excused };
}

const WAITING_HEADING = "Waiting for readings";

// .github/workflows/scheduled-checks.yml: its cron, 0 3,9,15,21 * * *
const SWEEP_EVERY_HOURS = 6;

const buildWaitBasis = (sweepsJudged: number) =>
	`**Gate basis:** ${sweepsJudged} runs, the readings a median needs (\`SWEEPS_JUDGED\` in \`scripts/lib/file-ci-time.js\`, #4283); the scheduled sweep alone gives ${24 / SWEEP_EVERY_HOURS} readings a day (its cron in \`.github/workflows/scheduled-checks.yml\`), so ${sweepsJudged} runs take at most ${sweepsJudged * SWEEP_EVERY_HOURS} hours; time floor none; assumes each sweep uploads its reports`;

const buildWaitGate = (sweepsJudged: number) =>
	`**Gated on:** ${sweepsJudged} runs have timed the current version of a file under "${WAITING_HEADING}" — abandon if: \`main\` holds none of those files`;

export function buildBody({
	toCut,
	excused,
	waiting,
	runs,
	sweepsJudged,
}: {
	toCut: FileTime[];
	excused: ExcusedFile[];
	waiting: readonly string[];
	runs: string[];
	sweepsJudged: number;
}): string {
	const window = runs.slice(0, sweepsJudged).join(", ");
	return [
		...(toCut.length === 0
			? [buildWaitGate(sweepsJudged), buildWaitBasis(sweepsJudged), ""]
			: []),
		"Filed automatically by `scripts/report-slow-test-files.mts`. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`The one ticket for every test file whose median CI time over the last ${sweepsJudged} runs of its current version is over the ${BUDGET} per-file budget (base §X8 (5)). Scheduled sweeps and the lander's batch runs both count (newest read ${window}).`,
		"",
		`${toCut.length} file(s) to cut, slowest first; ${toCut.filter(overLimit).length} over the ${LIMIT} per-file limit, which the scheduled sweep judges on its own last ${sweepsJudged} sweeps (#4293):`,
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
					"Not to be cut:",
					"",
					...excused.map(
						(f) => `- ${secs(f.medianSeconds)} — \`${f.file}\`: ${f.reason}`,
					),
					"",
				]
			: []),
		...(waiting.length > 0
			? [
					`## ${WAITING_HEADING}`,
					"",
					`Not to be cut yet: \`main\` changed each of these since this ticket listed it, and fewer than ${sweepsJudged} runs have timed the current version. A later reading lists or drops each:`,
					"",
					...waiting.map((file) => `- \`${file}\``),
					"",
					...(toCut.length > 0 ? [buildWaitBasis(sweepsJudged), ""] : []),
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
		`A file's newest line counts. A file over ${LIMIT} is listed for cutting whatever its reason. Re-read the list with \`${scriptCommand("report-slow-test-files.mts")} --dry-run\`. The next reading closes this issue once every file over ${BUDGET} has a reason and none it lists is waiting for readings.`,
		"",
		buildStandaloneLine("the per-file test-speed budgets (#1797, #4283)."),
	].join("\n");
}
