import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { expect } from "vitest";
import {
	buildArbiterCli,
	buildSeededRepo,
	live,
	readLockedPaths,
	type Sandbox,
	SCRIPT,
	store,
} from "./arbiter-testkit.ts";
import { keptSpawn } from "./kept-spawn.js";
import { waitUntil } from "./wait-for.ts";

export const buildOwnHunks = (sb: Sandbox) => {
	const { cli, readListing: out, inRepo } = buildArbiterCli(sb);
	const notes = "docs/notes.md";
	const seed = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n";
	const theirs = seed.replace("one", "ONE");
	const both = theirs.replace("nine", "NINE");
	const herHunkOnly = seed.replace("nine", "NINE");

	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" });

	const held = () => readLockedPaths().includes(notes);

	const aliceWrites = (text: string) => {
		out(["check", inRepo(notes), "alice"]);
		fs.writeFileSync(inRepo(notes), text);
		out(["record", inRepo(notes), "alice"]);
	};

	const commitOnly = (text: string) => {
		const disk = fs.readFileSync(inRepo(notes), "utf8");
		fs.writeFileSync(inRepo(notes), text);
		git("add", "--", notes);
		git("commit", "-q", "-m", "alice's hunk");
		fs.writeFileSync(inRepo(notes), disk);
	};

	const release = (...args: string[]) =>
		cli(["release", ...args, notes], { CLAUDE_CODE_SESSION_ID: "alice" });

	const committed = buildSeededRepo({ [notes]: seed });

	const reset = () => {
		committed.instantiate(sb.repo);
		live(sb, "alice");
		fs.writeFileSync(inRepo(notes), theirs);
	};

	return {
		notes,
		seed,
		theirs,
		both,
		herHunkOnly,
		git,
		held,
		aliceWrites,
		commitOnly,
		release,
		reset,
	};
};

export const buildWaiters = (sb: Sandbox) => {
	const { cli } = buildArbiterCli(sb);
	const waitAs = (
		sid: string,
		args: string[],
		extraEnv: Record<string, string> = {},
	) => {
		const child = keptSpawn("concurrent").spawn(
			process.execPath,
			[SCRIPT, "wait", ...args],
			{
				cwd: sb.repo,
				env: {
					...process.env,
					CLAUDE_CODE_SESSION_ID: sid,
					WFC_ARBITER_WAIT_POLL_S: "0.05",
					...extraEnv,
				},
			},
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		child.stderr.on("data", (d) => {
			stderr += d;
		});
		const done = new Promise<{
			status: number | null;
			stdout: string;
			stderr: string;
		}>((resolve) =>
			child.on("close", (status) => resolve({ status, stdout, stderr })),
		);
		return { child, done };
	};

	const wantOf = (sid: string) =>
		cli(["list"], { CLAUDE_CODE_SESSION_ID: sid })
			.stdout.split("\n")
			.find((l) => l.startsWith(`WAITING  ${sid} wants `)) ?? null;

	const started = (sid: string) =>
		waitUntil(`${sid}'s wait to be listed`, () => wantOf(sid));

	const aliceHolds = () => {
		const alice = live(sb, "alice");
		expect(store.claimIssue(540, alice).status).toBe("claimed");
		live(sb, "bob");
		return alice;
	};

	return { waitAs, wantOf, started, aliceHolds };
};
