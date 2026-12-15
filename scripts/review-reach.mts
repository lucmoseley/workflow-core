#!/usr/bin/env node
import { parseOrCode } from "./lib/cli-args.js";
import { gitOutcome } from "./lib/git.js";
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
import { type QueuedRef, type Read, reachReport } from "./lib/review-reach.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("review-reach.mts")} <start point> [<tree>]`;

const lines = (out: string): string[] => out.split("\n").filter(Boolean);

function git(root: string, args: string[]): Read<string> {
	const r = gitOutcome(args, [], root);
	return r.ok ? { ok: true, value: r.out } : r;
}

function changedPaths(root: string, from: string, to: string): Read<string[]> {
	const r = git(root, ["diff", "--name-only", "--no-renames", from, to]);
	return r.ok ? { ok: true, value: lines(r.value) } : r;
}

function forkPoint(root: string, a: string, b: string): Read<string> {
	const r = git(root, ["merge-base", a, b]);
	return r.ok ? { ok: true, value: r.value.trim() } : r;
}

function fetchShared(root: string): void {
	const fetched = git(root, [
		"fetch",
		"--quiet",
		"--no-tags",
		"--prune",
		REMOTE,
		trackingRefspec(VERIFIED_BRANCH),
		QUEUE_REFSPEC,
	]);
	if (!fetched.ok)
		writeFd(
			2,
			`Fetching ${REMOTE} failed, so this reads the last fetched queue refs: ${fetched.why}\n`,
		);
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
	const listed = git(root, [
		"for-each-ref",
		"--format=%(refname:lstrip=3) %(objectname)",
		`refs/remotes/${REMOTE}/queue/`,
	]);
	if (!listed.ok) {
		writeFd(2, `Listing the queue refs failed: ${listed.why}\n`);
		return 1;
	}
	const refs: QueuedRef[] = lines(listed.value).map((line) => {
		const [name = "", sha = ""] = line.split(" ");
		return { name, sha };
	});

	writeFd(
		1,
		reachReport({
			touched: touched.value,
			ownRef: ownQueueRef(root),
			refs,
			mainRef: VERIFIED_REF,
			changeOf: ({ sha }) => {
				const fork = forkPoint(root, VERIFIED_REF, sha);
				if (!fork.ok) return fork;
				const paths = changedPaths(root, fork.value, sha);
				return paths.ok
					? { ok: true, value: { fork: fork.value, paths: paths.value } }
					: paths;
			},
		}),
	);
	return 0;
}

if (import.meta.main) process.exitCode = main();
