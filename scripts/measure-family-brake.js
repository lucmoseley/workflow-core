#!/usr/bin/env node
const { flagValue, parseOrExit } = require("./lib/cli-args.js");
const {
	filingsOf,
	MIN_FILED,
	RATIO,
	replay,
	WINDOW_DAYS,
} = require("./lib/family-brake.js");
const { gh } = require("./lib/gh.js");
const { requireKey } = require("./lib/workflow-core-config.js");
const { writeFd } = require("./lib/write-fd.js");

const DAY_MS = 86_400_000;
const FIELDS = "number,title,labels,createdAt,closedAt";

/** @type {import("./lib/cli-args.js").CliSpec} */
const SPEC = {
	usage:
		"usage: node scripts/measure-family-brake.js [--days N] [--json]\n  Replays the last N days (default 7) of filings through the family brake.",
	flags: { "--days": "value", "--json": "boolean" },
};

/** @param {string} repo @param {string} search */
const listed = (repo, search) =>
	filingsOf(
		gh([
			"issue",
			"list",
			"--repo",
			repo,
			"--state",
			"all",
			"--search",
			search,
			"--limit",
			"1000",
			"--json",
			FIELDS,
		]),
	);

/** @param {number} at */
const dayOf = (at) => new Date(at).toISOString().slice(0, 10);

function main() {
	const parsed = parseOrExit(process.argv.slice(2), SPEC);
	const days = Number(flagValue(parsed.flags, "--days") ?? 7);
	if (!Number.isInteger(days) || days < 1) {
		writeFd(
			2,
			"measure-family-brake: --days takes a whole number of days, 1 or more.\n",
		);
		process.exit(2);
	}
	const repo = requireKey("tracker");
	const to = Date.now();
	const from = to - days * DAY_MS;
	const readFrom = from - WINDOW_DAYS * DAY_MS;
	const byNumber = new Map();
	for (let at = readFrom; at <= to; at += DAY_MS)
		for (const r of listed(repo, `created:${dayOf(at)}`))
			byNumber.set(r.number, r);
	for (const r of listed(
		repo,
		`closed:>=${dayOf(readFrom)} created:<${dayOf(readFrom)}`,
	))
		byNumber.set(r.number, r);
	const tripped = replay([...byNumber.values()], { from, to });
	const areas = [...tripped.entries()].map(([area, t]) => ({
		area,
		trippedAt: t.at,
		trippedBy: t.number,
		filed: t.filed,
		closed: t.closed,
		diverted: t.diverted.length,
	}));
	const result = {
		window: {
			from: new Date(from).toISOString(),
			to: new Date(to).toISOString(),
		},
		values: { windowDays: WINDOW_DAYS, minFiled: MIN_FILED, ratio: RATIO },
		read: byNumber.size,
		areas,
	};
	if (parsed.flags["--json"] === true) {
		writeFd(1, `${JSON.stringify(result, null, 2)}\n`);
		return;
	}
	writeFd(
		1,
		`Family brake replay, ${result.window.from} to ${result.window.to}: ${byNumber.size} issues read.\n` +
			(areas.length === 0
				? "No area would have tripped.\n"
				: areas
						.map(
							(a) =>
								`  ${a.area}: tripped ${a.trippedAt} by #${a.trippedBy} (${a.filed} filed, ${a.closed} closed over ${WINDOW_DAYS}d); ${a.diverted} findings diverted\n`,
						)
						.join("")),
	);
}

main();
