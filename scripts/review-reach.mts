#!/usr/bin/env node
import { parseOrCode } from "./lib/cli-args.js";
import { gitOutcome, SHORT_SHA } from "./lib/git.js";
import { worktreeRoot } from "./lib/host-root.js";
import {
	ownQueueRef,
	QUEUE_REFSPEC,
	REMOTE,
	trackingRefspec,
	VERIFIED_BRANCH,
	VERIFIED_REF,
} from "./lib/landing-refs.js";
import { entryAt } from "./lib/list-entry.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("review-reach.mts")} <start point> [<tree>]`;

const lines = (out: string): string[] => out.split("\n").filter(Boolean);
const short = (sha: string) => sha.slice(0, SHORT_SHA);

type Read<T> = { ok: true; value: T } | { ok: false; why: string };

function changedPaths(root: string, from: string, to: string): Read<string[]> {
	const r = gitOutcome(
		["diff", "--name-only", "--no-renames", from, to],
		[],
		root,
	);
	return r.ok ? { ok: true, value: lines(r.out) } : r;
}

function forkPoint(root: string, a: string, b: string): Read<string> {
	const r = gitOutcome(["merge-base", a, b], [], root);
	return r.ok ? { ok: true, value: r.out.trim() } : r;
}

function fetchShared(root: string): void {
	const fetched = gitOutcome(
		[
			"fetch",
			"--quiet",
			"--no-tags",
			"--prune",
			REMOTE,
			trackingRefspec(VERIFIED_BRANCH),
			QUEUE_REFSPEC,
		],
		[],
		root,
	);
	if (!fetched.ok)
		writeFd(
			2,
			`Fetching ${REMOTE} failed, so this reads the last fetched queue refs: ${fetched.why}\n`,
		);
}

function siblingLines(
	root: string,
	name: string,
	sha: string,
	touched: readonly string[],
): string[] {
	const fork = forkPoint(root, VERIFIED_REF, sha);
	const theirs = fork.ok ? changedPaths(root, fork.value, sha) : fork;
	if (!theirs.ok)
		return [
			`  ${name} at ${short(sha)}: its change since ${VERIFIED_REF} will not read (${theirs.why}); read it by hand`,
		];
	const shared = theirs.value.filter((p) => touched.includes(p));
	if (shared.length === 0 || !fork.ok) return [];
	return [
		`  ${name} at ${short(sha)}: ${shared.join(", ")}`,
		`    git diff ${fork.value} ${sha} -- ${shared.join(" ")}`,
	];
}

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
	fetchShared(root);

	const start = forkPoint(root, base, "HEAD");
	const touched = start.ok ? changedPaths(root, start.value, tree) : start;
	if (!touched.ok) {
		writeFd(
			2,
			`The diff from ${base} to ${tree} will not read: ${touched.why}\n\n${USAGE}\n`,
		);
		return 2;
	}
	const refs = gitOutcome(
		[
			"for-each-ref",
			"--format=%(refname:lstrip=3) %(objectname)",
			`refs/remotes/${REMOTE}/queue/`,
		],
		[],
		root,
	);
	if (!refs.ok) {
		writeFd(2, `Listing the queue refs failed: ${refs.why}\n`);
		return 1;
	}

	const ownRef = ownQueueRef(root);
	const siblings = lines(refs.out)
		.map((line) => line.split(" "))
		.filter(([name]) => name !== ownRef);
	const found = siblings.flatMap(([name = "", sha = ""]) =>
		siblingLines(root, name, sha, touched.value),
	);

	writeFd(
		1,
		found.length === 0
			? `No other queued ref touches a path this diff touches (${siblings.length} read).\n`
			: [
					"Other queued refs that touch a path this diff touches, each with the command that reads its change there:",
					...found,
					"",
				].join("\n"),
	);
	return 0;
}

if (import.meta.main) process.exitCode = main();
