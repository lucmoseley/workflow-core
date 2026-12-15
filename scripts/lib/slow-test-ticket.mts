import type { FileTime } from "./file-ci-time.js";
import { scriptCommand } from "./script-path.js";
import { buildStandaloneLine } from "./standalone-line.js";
import { FILE_BUDGET_MS, FILE_LIMIT_MS } from "./suite-ceiling.js";

export const TITLE = "Test files over their speed budget";

export const BUDGET = `${FILE_BUDGET_MS / 1000} s`;
const LIMIT = `${FILE_LIMIT_MS / 1000} s`;

const secs = (s: number) => `${Math.round(s)} s`;

const overLimit = (f: FileTime) => f.medianSeconds * 1000 > FILE_LIMIT_MS;

export function buildBody({
	over,
	runs,
	sweepsJudged,
}: {
	over: FileTime[];
	runs: string[];
	sweepsJudged: number;
}): string {
	const window = runs.slice(0, sweepsJudged).join(", ");
	return [
		"Filed automatically by `scripts/report-slow-test-files.mts`, which reads the scheduled sweep's per-file CI times once a day and rewrites this body. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.",
		"",
		`The one ticket for every test file whose median CI time over its last ${sweepsJudged} sweeps (latest ${window}) is over the ${BUDGET} per-file budget (base §X8 (5)). A slow file adds a line here, never a ticket of its own (R8089-1).`,
		"",
		`${over.length} file(s), slowest first; ${over.filter(overLimit).length} over the ${LIMIT} per-file limit, which holds the scheduled sweep red (#4293):`,
		"",
		...over.map(
			(f) =>
				`- ${secs(f.medianSeconds)}${overLimit(f) ? ` **over ${LIMIT}**` : ""} — \`${f.file}\` (${f.readings.map((r) => `${secs(r.seconds)} in run ${r.run}`).join(", ")})`,
		),
		"",
		"## What to do",
		"",
		`Cut the slowest file first, profiled first (#4290), or give it a header line saying why it needs the time. Re-read the list with \`${scriptCommand("report-slow-test-files.mts")} --dry-run\`. Close this issue once no file is over ${BUDGET}.`,
		"",
		buildStandaloneLine("the per-file test-speed budgets (#1797, #4283)."),
	].join("\n");
}
