#!/usr/bin/env node

import { flagValue, parseOrExit } from "./lib/cli-args.js";
import { now as readClock } from "./lib/clock.js";
import {
	DAY_MS,
	type Filing,
	LIST_LIMIT,
	MIN_FILED,
	RATIO,
	readFilings,
	replay,
	WINDOW_DAYS,
} from "./lib/family-brake.mts";
import { type GhRun, gh as runGh } from "./lib/gh.js";
import { requireKey } from "./lib/workflow-core-config.js";
import { writeFd } from "./lib/write-fd.js";

// guess, #7118: a week holds the 12-02 flood and its run-up
const DEFAULT_DAYS = 7;

const USAGE = `usage: node scripts/measure-family-brake.mts [--days N] [--json]\n  Replays the last N days (default ${DEFAULT_DAYS}) of filings through the family brake.`;

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export function measureFamilyBrake(
	{ days: given, json }: { days: string | undefined; json: boolean },
	{ gh, repo, now }: { gh: GhRun; repo: string; now: number },
): { code: number; stdout: string; stderr: string } {
	const days = given === undefined ? DEFAULT_DAYS : Number(given);
	if (!Number.isInteger(days) || days < 1)
		return {
			code: 2,
			stdout: "",
			stderr:
				"measure-family-brake: --days takes a whole number of days, 1 or more.\n",
		};
	const from = now - days * DAY_MS;
	const readFrom = from - WINDOW_DAYS * DAY_MS;
	const read = (search: string) =>
		readFilings(
			gh,
			repo,
			["--state", "all", "--search", search, "--limit", String(LIST_LIMIT)],
			"number,title,labels,body,createdAt,closedAt",
		);
	const byNumber = new Map<number, Filing>();
	for (let at = readFrom; at <= now; at += DAY_MS)
		for (const r of read(`created:${dayOf(at)}`)) byNumber.set(r.number, r);
	for (const r of read(
		`closed:>=${dayOf(readFrom)} created:<${dayOf(readFrom)}`,
	))
		byNumber.set(r.number, r);
	const areas = [...replay([...byNumber.values()], { from, to: now })].map(
		([area, t]) => ({
			area,
			trippedAt: t.at,
			trippedBy: t.number,
			filed: t.filed,
			closed: t.closed,
			diverted: t.diverted.length,
		}),
	);
	const window = {
		from: new Date(from).toISOString(),
		to: new Date(now).toISOString(),
	};
	const result = {
		window,
		values: { windowDays: WINDOW_DAYS, minFiled: MIN_FILED, ratio: RATIO },
		read: byNumber.size,
		areas,
	};
	const lines = [
		`Family brake replay, ${window.from} to ${window.to}: ${byNumber.size} issues read.`,
		...(areas.length === 0 ? ["No area would have tripped."] : []),
		...areas.map(
			(a) =>
				`  ${a.area}: tripped ${a.trippedAt} by #${a.trippedBy} (${a.filed} filed, ${a.closed} closed over ${WINDOW_DAYS}d); ${a.diverted} findings diverted`,
		),
	];
	return {
		code: 0,
		stdout: json
			? `${JSON.stringify(result, null, 2)}\n`
			: `${lines.join("\n")}\n`,
		stderr: "",
	};
}

if (import.meta.main) {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--days": "value", "--json": "boolean" },
	});
	const out = measureFamilyBrake(
		{ days: flagValue(flags, "--days"), json: flags["--json"] === true },
		{ gh: runGh, repo: requireKey("tracker"), now: readClock() },
	);
	writeFd(1, out.stdout);
	writeFd(2, out.stderr);
	process.exitCode = out.code;
}
