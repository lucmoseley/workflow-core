#!/usr/bin/env node
import { parseOrCode } from "./lib/cli-args.js";
import { execGit } from "./lib/git.js";
import { worktreeRoot } from "./lib/host-root.js";
import { entryAt } from "./lib/list-entry.mts";
import {
	describeEntry,
	isInert,
	loadRegister,
	reviewEntries,
	watermarkLine,
} from "./lib/rulings.mts";
import { readTouches } from "./lib/rulings-touches.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("rulings-review.mts")} <start point> [<tree>]`;

function main(): number {
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: {},
		min: 1,
		max: 2,
	});
	if (typeof parsed === "number") return parsed;
	const base = entryAt(parsed.positionals, 0, "start point");
	const tree = parsed.positionals[1] ?? "HEAD";
	const root = worktreeRoot();
	const reg = loadRegister(root);
	if (isInert(reg)) {
		writeFd(
			1,
			"The rulings register holds no in-force entry, so the Spec axis has no ruling to check the diff against.\n",
		);
		return 0;
	}
	if (reg.faults.length > 0) {
		writeFd(
			2,
			`The rulings register is malformed, so no entry can be handed to review:\n${reg.faults.map((f) => `  ${f}`).join("\n")}\n`,
		);
		return 1;
	}
	const messages = String(
		execGit(["log", "--format=%B", `${base}..HEAD`], {
			cwd: root,
			encoding: "utf8",
		}),
	);
	const { entries, departed } = reviewEntries(
		reg,
		readTouches(reg, root, { from: base, to: tree }),
		messages,
	);
	if (entries.length === 0) {
		writeFd(
			1,
			"No rulings-register entry governs the paths this diff touches, and no commit's Rulings: trailer names one.\n",
		);
		return 0;
	}
	const mark = watermarkLine(reg);
	writeFd(
		1,
		[
			"The rulings-register entries this diff's Rulings: trailer names or must name:",
			...entries.map(
				(e) =>
					`  ${describeEntry(e)}${e.status === "in-force" ? "" : ` [${e.status}]`}`,
			),
			...departed.map(
				(d) => `  Departs from ${d.id} (${d.effect}): ${d.reason}`,
			),
			...(mark ? [mark] : []),
			"",
		].join("\n"),
	);
	return 0;
}

if (import.meta.main) process.exitCode = main();
