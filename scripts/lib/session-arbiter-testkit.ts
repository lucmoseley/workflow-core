import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, expect } from "vitest";
import {
	buildArbiterCli,
	gitRepo,
	registerSession,
	type Sandbox,
} from "./arbiter-testkit.ts";

export const buildRepoReaders = (sb: Sandbox) => {
	const readRecoveredBlob = (context: string, prune = false) => {
		const sha = context.match(/git cat-file -p ([0-9a-f]{40,64})/)?.[1];
		expect(sha).toBeTruthy();
		if (prune)
			execFileSync("git", ["gc", "--prune=now", "-q"], { cwd: sb.repo });
		return execFileSync("git", ["cat-file", "-p", sha as string], {
			cwd: sb.repo,
			encoding: "utf8",
		});
	};

	const readRefs = () =>
		execFileSync(
			"git",
			["for-each-ref", "--format=%(refname)", "refs/arbiter/"],
			{
				cwd: sb.repo,
				encoding: "utf8",
			},
		)
			.split("\n")
			.filter(Boolean);

	return { readRecoveredBlob, readRefs };
};

export const useClobberRepo = (sb: Sandbox) => {
	beforeEach(() => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
		registerSession(sb, "alice", process.pid);
	});
};

export const buildClobberWriters = (sb: Sandbox) => {
	const { readListing: out, inRepo } = buildArbiterCli(sb);

	const write = (rel: string, text: string) =>
		fs.writeFileSync(inRepo(rel), text);
	const parseNotes = (stdout: string) =>
		stdout ? JSON.parse(stdout).hookSpecificOutput : {};

	const aliceWrites = (rel: string, text: string) => {
		const pre = out(["check", inRepo(rel), "alice"]);
		write(rel, text);
		out(["record", inRepo(rel), "alice"]);
		return pre;
	};

	return { write, parseNotes, aliceWrites };
};
