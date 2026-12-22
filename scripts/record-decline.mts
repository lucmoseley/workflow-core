#!/usr/bin/env node

import { exitWith, parseOrExit, usageRefusal } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import {
	appendDecline,
	DECLINES_REL,
	type DeclineRow,
	normalisePath,
	rowFaults,
	TEXT_FIELDS,
} from "./lib/declines.mts";
import { worktreeRoot } from "./lib/host-root.js";
import { parseIssueNumber } from "./lib/issue-number.js";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const flagUsage = TEXT_FIELDS.map(({ flag, hint, required }) =>
	required ? `${flag} "<${hint}>"` : `[${flag} "<${hint}>"]`,
).join(" ");

const USAGE = `usage: node ${scriptPath("record-decline.mts")} <ticket> --path <repo-relative file or folder> [--path …] ${flagUsage}. Appends one row to ${DECLINES_REL} for a critic finding not fixed before an approval, and prints its id, D<ticket>-<n>, for the approval question's **Declined:** block.`;

function main() {
	const { flags, lists, positionals } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--path": "list",
			...Object.fromEntries(TEXT_FIELDS.map(({ flag }) => [flag, "value"])),
		},
		min: 1,
	});
	const ticket = parseIssueNumber(positionals[0]);
	if (ticket === null)
		return exitWith(
			usageRefusal(USAGE, `'${positionals[0]}' is not an issue number`),
		);
	const row: Record<string, unknown> = {
		ticket,
		paths: (lists["--path"] ?? []).map((p) => normalisePath(p) ?? p),
		...Object.fromEntries(
			TEXT_FIELDS.map(({ flag, key }) => {
				const v = flags[flag];
				return [key, typeof v === "string" ? v.trim() : ""];
			}),
		),
		acceptedBy: "",
		date: new Date(now()).toISOString().slice(0, 10),
	};
	const faults = rowFaults(row);
	if (faults.length > 0)
		return exitWith(
			usageRefusal(
				USAGE,
				`refused, nothing written:\n${faults.map((f) => `  - ${f}`).join("\n")}`,
			),
		);
	const written = appendDecline(worktreeRoot(), row as Omit<DeclineRow, "id">);
	writeFd(1, `${written.id}\n`);
}

main();
