#!/usr/bin/env node

import { recordWrite } from "./lib/arbiter-ledger.js";
import { caught } from "./lib/caught.js";
import { exitWith, parseOrExit, usageRefusal } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { readCommit } from "./lib/commit-sha.js";
import {
	appendDecline,
	type Closing,
	closeDeclines,
	closingFaults,
	DECLINES_REL,
	type DeclineRow,
	normalisePath,
	readDeclines,
	rowFaults,
	TEXT_FIELDS,
} from "./lib/declines.mts";
import { gitReader, SHA_SHAPE } from "./lib/git.js";
import { worktreeRoot } from "./lib/host-root.js";
import { parseIssueNumber } from "./lib/issue-number.js";
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { writeFd } from "./lib/write-fd.js";

const flagUsage = TEXT_FIELDS.map(({ flag, hint, required }) =>
	required ? `${flag} "<${hint}>"` : `[${flag} "<${hint}>"]`,
).join(" ");

const USAGE = `usage: node ${scriptPath("record-decline.mts")} <ticket> --path <repo-relative file or folder> [--path …] ${flagUsage}. Records a critic finding not fixed before an approval, and prints its id, D<ticket>-<n>, for the approval question's **Declined:** block.
       node ${scriptPath("record-decline.mts")} --fixed D<ticket>-<n>=<sha> [--fixed …]. Closes each row whose finding a commit has since fixed.`;

const FIXED_PAIR = new RegExp(`^(D[1-9]\\d*-[1-9]\\d*)=(${SHA_SHAPE})$`);

const refuse = (faults: string[]) =>
	exitWith(
		usageRefusal(
			USAGE,
			`refused, nothing written:\n${faults.map((f) => `  - ${f}`).join("\n")}`,
		),
	);

function trackRegister(root: string) {
	const git = (...args: string[]) => {
		const read = gitReader(root)([...args, "--", DECLINES_REL], []);
		if (!read.ok) throw new Error(read.why);
		return read.out;
	};
	if (git("ls-files", "--others", "--exclude-standard")) git("add", "-N");
}

// workflow-core#8720
function creditRegister(root: string) {
	const session = fromEnv();
	if (!session) return;
	try {
		trackRegister(root);
		recordWrite(DECLINES_REL, session);
	} catch (e) {
		writeFd(
			2,
			`${DECLINES_REL} was written but not recorded as this session's (${caught(e).message}), so the turn-end guard will not name it. Commit it before the turn ends.\n`,
		);
	}
}

function closeFixed(pairs: string[]) {
	const root = worktreeRoot();
	const faults: string[] = [];
	const closings = new Map<string, Closing>();
	for (const pair of pairs) {
		const [, id, sha] = pair.match(FIXED_PAIR) ?? [];
		if (!id || !sha) {
			faults.push(`--fixed takes D<ticket>-<n>=<sha>, not ${pair}`);
			continue;
		}
		if (closings.has(id)) faults.push(`${id} is given twice`);
		const read = readCommit(gitReader(root), sha);
		if (!read.ok) faults.push(`git could not look up ${sha}: ${read.why}`);
		else if (!read.sha) faults.push(`${sha} is not a commit in this repo`);
		closings.set(id, { fixedBy: (read.ok && read.sha) || "" }); // ruling:R8406-1
	}
	faults.push(...closingFaults(readDeclines(root), [...closings.keys()]));
	if (faults.length > 0) return refuse(faults);
	closeDeclines(root, closings);
	creditRegister(root);
	writeFd(1, `${[...closings.keys()].join("\n")}\n`);
}

function main() {
	const { flags, lists, positionals } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--path": "list",
			"--fixed": "list",
			...Object.fromEntries(TEXT_FIELDS.map(({ flag }) => [flag, "value"])),
		},
		max: 1,
	});
	const { "--fixed": fixed, ...rowLists } = lists;
	if (fixed) {
		const others = [
			...positionals,
			...Object.keys(rowLists),
			...Object.keys(flags),
		];
		return others.length > 0
			? refuse([`--fixed goes alone, not with ${others.join(", ")}`])
			: closeFixed(fixed);
	}
	const ticket = parseIssueNumber(positionals[0]);
	if (ticket === null)
		return exitWith(
			usageRefusal(
				USAGE,
				positionals[0] === undefined
					? "a ticket or --fixed is required"
					: `'${positionals[0]}' is not an issue number`,
			),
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
	if (faults.length > 0) return refuse(faults);
	const root = worktreeRoot();
	const written = appendDecline(root, row as Omit<DeclineRow, "id">);
	creditRegister(root);
	writeFd(1, `${written.id}\n`);
}

main();
