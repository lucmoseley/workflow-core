#!/usr/bin/env node
import { parseOrCode } from "./lib/cli-args.js";
import { readText } from "./lib/file-read.js";
import { gitOutcome } from "./lib/git.js";
import { worktreeRoot } from "./lib/host-root.js";
import { entryAt } from "./lib/list-entry.mts";
import {
	LOCAL_REL,
	standardsBase,
	standardsShown,
} from "./lib/review-standards.js";
import { coreRoot, scriptPath } from "./lib/script-path.js";
import { buildStandardsSections } from "./lib/standards-sections.mts";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("review-standards-sections.mts")} <start point> [<tree>] [-- <path>...]`;

function git(root: string, args: string[]): string {
	const r = gitOutcome(args, [], root);
	if (!r.ok) throw new Error(r.why);
	return r.out;
}

const entries = (out: string): string[] => out.split("\0").filter(Boolean);

function sections(
	root: string,
	from: string,
	tree: string | undefined,
	paths: string[],
): string {
	const to = tree ?? "HEAD";
	const isRange =
		!tree && git(root, ["cat-file", "-t", from]).trim() !== "tree";
	const start = isRange ? git(root, ["merge-base", from, to]).trim() : from;
	const changed = entries(
		git(root, [
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			start,
			to,
			"--",
			...paths,
		]),
	);
	if (changed.length === 0)
		throw new Error(`the diff from ${from} to ${to} is empty`);
	const isPresent = (rev: string, rel: string) =>
		git(root, ["ls-tree", "--name-only", "-z", rev, "--", rel]) !== "";
	const show = (rev: string, rel: string) =>
		git(root, ["cat-file", "blob", `${rev}:${rel}`]);

	const basePath = standardsBase(coreRoot(), root);
	const base = readText(basePath);
	if (base.state !== "read")
		throw new Error(`the standards base will not read: ${basePath}`);

	return buildStandardsSections({
		base: base.data,
		baseShown: standardsShown(basePath, root),
		local: isPresent(to, LOCAL_REL) ? show(to, LOCAL_REL) : null,
		files: changed.map((rel) => ({
			path: rel,
			text: show(isPresent(to, rel) ? to : start, rel),
		})),
	});
}

function main(): number {
	const argv = process.argv.slice(2);
	const split = argv.indexOf("--");
	const parsed = parseOrCode(split === -1 ? argv : argv.slice(0, split), {
		usage: USAGE,
		flags: {},
		min: 1,
		max: 2,
	});
	if (typeof parsed === "number") return parsed;
	try {
		writeFd(
			1,
			sections(
				worktreeRoot(),
				entryAt(parsed.positionals, 0, "start point"),
				parsed.positionals[1],
				split === -1 ? [] : argv.slice(split + 1),
			),
		);
		return 0;
	} catch (e) {
		writeFd(
			2,
			`No standards sections printed: ${e instanceof Error ? e.message : String(e)}\n`,
		);
		return 1;
	}
}

if (import.meta.main) process.exitCode = main();
