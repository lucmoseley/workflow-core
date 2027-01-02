import type { SlowFile } from "./file-ci-time.js";
import { MEDIAN_RULE, SLOW_FILE_RULE } from "./file-ci-time.js";
import { buildBasisLine, buildGateLines } from "./gate-lines.mts";
import { buildLineRe } from "./marker-line.js";
import { requiredGroup } from "./regex-group.mts";
import { scriptCommand } from "./script-path.js";
import { shellQuote } from "./sh-quote.mts";
import { buildStandaloneLine } from "./standalone-line.js";
import { FILE_BUDGET_MS, FILE_LIMIT_MS } from "./suite-ceiling.js";

export const TITLE = "Test files over their speed budget";

export const BUDGET = `${FILE_BUDGET_MS / 1000} s`;
const LIMIT = `${FILE_LIMIT_MS / 1000} s`;

const secs = (s: number) => `${Math.round(s)} s`;

const REASON_MARKER = "Needs its time";
const REASON_LINE = buildLineRe(
	REASON_MARKER,
	"`([^`\\n]+)`(?: at (\\d+(?:\\.\\d+)?) ?s)? — (\\S.*)$",
	"gm",
	"(?:[-*+][ \\t]+)?",
);
const REASON_FORMAT = `**${REASON_MARKER}:** \`<path from the repo root>\` at <its time in the list> s — <reason>`;
const WITHDRAWAL = "withdrawn:";
const WITHDRAWAL_FORMAT = `**${REASON_MARKER}:** \`<path from the repo root>\` — ${WITHDRAWAL} <why>`;
// guess, #8660
const REASON_GROWTH = 1.5; // ruling:R8660-2

interface StatedReason {
	seconds: number;
	reason: string;
}

interface ExcusedFile extends SlowFile {
	reason: string;
}

const LISTED_LINE = /^- (?:\d+ s(?: \*\*over \d+ s\*\*)? — )?`([^`\n]+)`/gm;

export const parseListed = (body: string): string[] =>
	[...body.matchAll(LISTED_LINE)].map((m) => requiredGroup(m, 1, LISTED_LINE));

export function parseReasons(
	oldestFirst: readonly string[],
): Map<string, StatedReason> {
	const reasons = new Map<string, StatedReason>();
	for (const body of oldestFirst)
		for (const m of body.matchAll(REASON_LINE)) {
			const file = requiredGroup(m, 1, REASON_LINE);
			const reason = requiredGroup(m, 3, REASON_LINE).trim();
			const seconds = m[2];
			if (seconds && !reason.toLowerCase().startsWith(WITHDRAWAL))
				reasons.set(file, { seconds: Number(seconds), reason });
			else reasons.delete(file);
		}
	return reasons;
}

export function splitByReason(
	over: readonly SlowFile[],
	reasons: ReadonlyMap<string, StatedReason>,
): { toCut: SlowFile[]; excused: ExcusedFile[] } {
	const toCut: SlowFile[] = [];
	const excused: ExcusedFile[] = [];
	for (const f of over) {
		const stated = reasons.get(f.file);
		if (
			stated === undefined ||
			f.overLimit ||
			Math.round(f.medianSeconds) > stated.seconds * REASON_GROWTH
		)
			toCut.push(f);
		else excused.push({ ...f, reason: stated.reason });
	}
	return { toCut, excused };
}

const WAITING_HEADING = "Waiting for readings";
const WAITING_SEPARATOR = ",";

export const parseWaiting = (given: string): string[] =>
	given.split(WAITING_SEPARATOR);

const SWEEP_EVERY_HOURS = 6;
const RUNS_TO_LIST = SLOW_FILE_RULE.readings;

const WAIT_BASIS = `${RUNS_TO_LIST} runs, the readings the listing rule needs (\`SLOW_FILE_RULE\` in \`scripts/lib/file-ci-time.js\`, #8184); the scheduled sweep alone gives ${24 / SWEEP_EVERY_HOURS} readings a day (its cron in \`.github/workflows/scheduled-checks.yml\`), so ${RUNS_TO_LIST} runs take at most ${RUNS_TO_LIST * SWEEP_EVERY_HOURS} hours; time floor none; assumes each sweep uploads its reports`;

const COMMAND = scriptCommand("report-slow-test-files.mts");

const buildWaitGate = (waiting: readonly string[]): string[] =>
	buildGateLines({
		condition: `${RUNS_TO_LIST} runs have timed the current version of a file under "${WAITING_HEADING}"`,
		check: `${COMMAND} --wait-check ${shellQuote(waiting.join(WAITING_SEPARATOR))} 2>&1`, // ruling:R8766-1
		abandonIf: "`main` holds none of those files",
		basis: WAIT_BASIS,
	});

export function buildWaitReading(runsByFile: ReadonlyMap<string, number>) {
	const [most, ...rest] = [...runsByFile].sort(([, a], [, b]) => b - a);
	if (most === undefined) return ["unmet: `main` holds none of the files"];
	return [
		`${most[1]} of ${RUNS_TO_LIST} runs have timed the current version of ${most[0]}`,
		...rest.map(([file, runs]) => `${runs} run(s): ${file}`),
	];
}

export function buildBody({
	toCut,
	excused,
	waiting,
}: {
	toCut: SlowFile[];
	excused: ExcusedFile[];
	waiting: readonly string[];
}): string {
	return [
		...(toCut.length === 0 ? [...buildWaitGate(waiting), ""] : []),
		"Filed automatically by `scripts/report-slow-test-files.mts`. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`The one ticket for every test file over the ${BUDGET} per-file budget (base §X8 (5)) in at least ${SLOW_FILE_RULE.over} of the last ${RUNS_TO_LIST} runs of its current version, each shown at its median. A file over the ${LIMIT} limit at the median of its last ${MEDIAN_RULE.readings} is listed on those alone. Scheduled sweeps and the lander's batch runs both count.`,
		"",
		`${toCut.length} file(s) to cut, slowest first; ${toCut.filter((f) => f.overLimit).length} over the ${LIMIT} per-file limit, which fails the scheduled sweep on these same readings (#4293):`,
		"",
		...toCut.map(
			(f) =>
				`- ${secs(f.medianSeconds)}${f.overLimit ? ` **over ${LIMIT}**` : ""} — \`${f.file}\` (${f.readings.map((r) => `${secs(r.seconds)} in run ${r.run}`).join(", ")})`,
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
					`Not to be cut yet: fewer than ${RUNS_TO_LIST} runs have timed the current version of each:`,
					"",
					...waiting.map((file) => `- \`${file}\``),
					"",
					...(toCut.length > 0 ? [buildBasisLine(WAIT_BASIS), ""] : []),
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
		`A file's newest line counts. A reason lapses once the file's median passes ${REASON_GROWTH} times the time it states; withdraw one with \`${WITHDRAWAL_FORMAT}\`. A file over ${LIMIT} is listed for cutting whatever its reason. Re-read the list with \`${COMMAND} --dry-run\`. The next reading closes this issue once every file so listed has a reason and none it lists is waiting for readings.`,
		"",
		buildStandaloneLine("the per-file test-speed budgets (#1797, #4283)."),
	].join("\n");
}
