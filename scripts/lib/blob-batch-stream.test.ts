// @vitest-environment node

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { matchBlobGroups } from "./blob-batch-stream.js";
import { orFallback } from "./caught.js";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";

describe("matchBlobGroups — groups of blobs tested through one streaming batch (#4542)", () => {
	let root: string;
	const ids: Record<string, string> = {};
	const big = `${"x".repeat(199)}\n`.repeat(2000);
	beforeAll(() => {
		const scratch = mkScratchDir("blob-batch-stream-");
		fs.mkdirSync(path.join(scratch, "no-hooks"));
		root = path.join(scratch, "repo");
		initGitRepo(root, path.join(scratch, "no-hooks"));
		for (const [name, text] of Object.entries({
			one: "one\n",
			two: "two\n",
			big,
		}))
			ids[name] = execFileSync("git", ["hash-object", "-w", "--stdin"], {
				cwd: root,
				input: text,
				encoding: "utf8",
			}).trim();
	});
	afterAll(() => {
		fs.rmSync(path.dirname(root), { recursive: true, force: true });
	});

	const is = (text: string) => (body: Buffer) => body.toString() === text;
	const Missing = "0".repeat(40);

	it("answers each group, a body far over one chunk read whole and a missing blob skipped", async () => {
		const found = await matchBlobGroups(
			[
				{ blobs: [Missing, ids.one, ids.big], test: is(big) },
				{ blobs: [ids.two], test: is("one\n") },
				{ blobs: [], test: () => true },
			],
			{ cwd: root },
		);
		expect(found).toEqual([true, false, false]);
	});

	it("stops testing a group at its first match", async () => {
		const seen: string[] = [];
		const found = await matchBlobGroups(
			[
				{
					blobs: [ids.one, ids.two, ids.big],
					test: (body: Buffer) => {
						seen.push(body.toString().slice(0, 4));
						return seen.length === 1;
					},
				},
			],
			{ cwd: root },
		);
		expect(found).toEqual([true]);
		expect(seen).toEqual(["one\n"]);
	});

	const readPidsInRoot = () =>
		fs
			.readdirSync("/proc")
			.filter((pid) =>
				orFallback(() => fs.readlinkSync(`/proc/${pid}/cwd`) === root, false),
			);

	it("reads a live process working in the repo", async () => {
		const child = spawn("sleep", ["30"], { cwd: root });
		try {
			await new Promise((r) => child.once("spawn", r));
			expect(readPidsInRoot()).toContain(String(child.pid));
		} finally {
			child.kill("SIGKILL");
		}
	});

	it("resolves an early match only once its git child has exited (#6281)", async () => {
		// guess, #6281: long enough that a resolve ahead of the exit finds the child in /proc
		const deathDelaySeconds = 0.3;
		// guess, #6281: 50 bodies of 400 kB overfill the pipe, so git is mid-batch at the first match
		const trailingBlobs = 50;
		const slowToDie = path.join(path.dirname(root), "slow-git");
		const killed = path.join(path.dirname(root), "killed");
		fs.writeFileSync(
			slowToDie,
			`#!/bin/sh\ntrap 'touch ${killed}; kill $!; sleep ${String(deathDelaySeconds)}; exit 143' TERM\nexec 3<&0\ngit "$@" <&3 &\nwait\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("WFC_GIT", slowToDie);
		const found = await matchBlobGroups(
			[
				{
					blobs: [ids.one, ...new Array(trailingBlobs).fill(ids.big)],
					test: is("one\n"),
				},
			],
			{ cwd: root },
		);
		expect(found).toEqual([true]);
		expect(readPidsInRoot()).toEqual([]);
		expect(fs.existsSync(killed)).toBe(true);
	});

	it("rejects where git cannot run the batch", async () => {
		await expect(
			matchBlobGroups([{ blobs: [ids.one], test: () => false }], {
				cwd: path.join(root, "gone"),
			}),
		).rejects.toThrow();
	});
});
