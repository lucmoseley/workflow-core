#!/usr/bin/env node
import fs from "node:fs";
import { parseOrCode } from "./lib/cli-args.js";
import { execGit } from "./lib/git.js";
import { worktreeRoot } from "./lib/host-root.js";
import { entryAt } from "./lib/list-entry.mts";
import {
	describeEntry,
	isInert,
	loadRegister,
	parseStands,
	reviewEntries,
	watermarkLine,
} from "./lib/rulings.mts";
import { readTouches } from "./lib/rulings-touches.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("rulings-review.mts")} <start point> [<tree>] [--message <file>]`;

const buildStandsLines = (messages: readonly string[]): string[] => {
	const claims = messages.flatMap((m) => parseStands(m).claims);
	if (claims.length === 0) return [];
	return [
		"Each Stands: line these commits carry claims its edit changes nothing the ruling states; check it against the diff:",
		...claims.map((s) => `  ${s.id} still stands: ${s.change}`),
	];
};

function main(): number {
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--message": "value" },
		min: 1,
		max: 2,
	});
	if (typeof parsed === "number") return parsed;
	const base = entryAt(parsed.positionals, 0, "start point");
	const tree = parsed.positionals[1] ?? "HEAD";
	const root = worktreeRoot();
	const reg = loadRegister(root);
	const committed = String(
		execGit(["log", "--format=%B%x00", `${base}..HEAD`], {
			cwd: root,
			encoding: "utf8",
		}),
	).split("\0");
	const draft = parsed.flags["--message"];
	const messages =
		typeof draft === "string"
			? [...committed, fs.readFileSync(draft, "utf8")]
			: committed;
	const print = (lines: string[]) =>
		writeFd(1, `${[...lines, ...buildStandsLines(messages)].join("\n")}\n`);
	if (isInert(reg)) {
		print(["The rulings register holds no in-force entry."]);
		return 0;
	}
	if (reg.faults.length > 0) {
		writeFd(
			2,
			`The rulings register is malformed:\n${reg.faults.map((f) => `  ${f}`).join("\n")}\n`,
		);
		return 1;
	}
	const { entries, departed } = reviewEntries(
		reg,
		readTouches(reg, root, { from: base, to: tree }),
		messages,
	);
	if (entries.length === 0) {
		print([
			"No rulings-register entry governs the paths this diff touches, and no commit's Rulings: trailer names one.",
		]);
		return 0;
	}
	const mark = watermarkLine(reg);
	print([
		"The rulings-register entries that govern what this diff touches or that its Rulings: trailer names:",
		...entries.map((e) => `  ${describeEntry(e)}`),
		...departed.map(
			(d) => `  Departs from the means of ${d.id} (${d.effect}): ${d.reason}`,
		),
		...(mark ? [mark] : []),
	]);
	return 0;
}

if (import.meta.main) process.exitCode = main();
