// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { projectSlug } from "./lib/project-slug.js";
import { runInProcessAsync } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "measure-worktree-model.js");
// guess, #7554: far enough ahead that a commit made mid-test falls inside the window
const UNTIL_AHEAD_MS = 60_000;
// guess, #7554: past UNTIL_AHEAD_MS, as the parser refuses an --until later than now
const CLOCK_AHEAD_MS = 120_000;

let tmp: string;
let main: string;
let seat: string;
let since: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const run = (...args: string[]) =>
	runInProcessAsync(SCRIPT, ["--since", since, ...args], {
		cwd: main,
		env: {
			...process.env,
			HOME: path.join(tmp, "home"),
			CLAUDE_PROJECT_DIR: main,
			WFC_CLAUDE_CONFIG_A: seat,
			WFC_CLAUDE_CONFIG_B: path.join(tmp, "seat-b"),
			WFC_CLAUDE_CONFIG_C: path.join(tmp, "seat-c"),
			WFC_REFILL_DIR: path.join(tmp, "refill"),
			WFC_NOW: new Date(Date.now() + CLOCK_AHEAD_MS).toISOString(),
		},
	});

function writeTranscript(at: number) {
	const dir = path.join(seat, "projects", projectSlug(main));
	fs.mkdirSync(dir, { recursive: true });
	const records = [
		{
			type: "assistant",
			timestamp: new Date(at).toISOString(),
			message: {
				content: [
					{
						type: "tool_use",
						id: "t1",
						name: "Edit",
						input: { file_path: path.join(main, "a.txt") },
					},
				],
			},
		},
		{
			type: "user",
			timestamp: new Date(at + 1500).toISOString(),
			message: {
				content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
			},
		},
	];
	fs.writeFileSync(
		path.join(dir, "s1.jsonl"),
		`${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
	);
	const when = new Date(at + 1500);
	fs.utimesSync(path.join(dir, "s1.jsonl"), when, when);
}

const cloned = defineTemplate((dir) => {
	const origin = path.join(dir, "origin.git");
	const seed = path.join(dir, "seed");
	const clone = path.join(dir, "main");
	git(dir, "init", "-q", "--bare", "-b", "main", origin);
	git(dir, "init", "-q", "-b", "main", seed);
	fs.writeFileSync(path.join(seed, "a.txt"), "v1\n");
	git(seed, "add", "-A");
	git(seed, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "v1");
	git(seed, "push", "-q", origin, "main", "main:landing");
	git(dir, "clone", "-q", origin, clone);
	git(clone, "config", "user.email", "t@t");
	git(clone, "config", "user.name", "t");
});

beforeEach(() => {
	tmp = cloned.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtm-"))),
	);
	main = path.join(tmp, "main");
	seat = path.join(tmp, "seat-a");
	since = new Date(Date.now() + 1000).toISOString();
	writeTranscript(Date.parse(since) + 1000);
});

afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("passes a main checkout no session wrote, and times its Edit", async () => {
	const r = await run(
		"--until",
		new Date(Date.now() + UNTIL_AHEAD_MS).toISOString(),
		"--json",
	);

	expect(r.status, r.stderr).toBe(0);
	const out = JSON.parse(r.stdout);
	expect(out.failed).toBe(false);
	expect(out.costs.edit).toMatchObject({ n: 1, p50: 1500 });
});

it("fails on a commit made on main, and says so on stderr", async () => {
	await new Promise((resolve) => setTimeout(resolve, 2100));
	fs.writeFileSync(path.join(main, "a.txt"), "v2\n");
	git(main, "commit", "-qam", "on main");

	const r = await run(
		"--until",
		new Date(Date.now() + UNTIL_AHEAD_MS).toISOString(),
	);

	expect(r.status, r.stderr).toBe(1);
	expect(r.stderr).toMatch(/^FAIL commits on main not on origin\/main: 1 /m);
	expect(r.stdout).toBe("");
});

it("refuses a window that ends before it starts", async () => {
	const r = await run("--until", "2000-01-01T00:00:00Z");

	expect(r.status).toBe(2);
	expect(r.stderr).toContain("--since must fall before --until");
});

it("refuses a zoneless time rather than reading it as local", async () => {
	const r = await run("--until", "2026-12-01T00:00:00");

	expect(r.status).toBe(2);
	expect(r.stderr).toContain("--until takes an RFC 3339 time with its offset");
});

it("reads not-moved lines from the lander log's rotated generation, then its live one (#6404)", async () => {
	const markers = path.join(main, ".claude", "tmp", "markers");
	fs.mkdirSync(markers, { recursive: true });
	const at = new Date(Date.parse(since) + 2000).toISOString();
	fs.writeFileSync(
		path.join(markers, ".lander.log.1"),
		`${at} level main\nrefused: rotated away\n`,
	);
	const later = new Date(Date.parse(since) + 3000).toISOString();
	fs.writeFileSync(
		path.join(markers, ".lander.log"),
		`${later} level main\nrefused: still live\n`,
	);

	const r = await run(
		"--until",
		new Date(Date.now() + UNTIL_AHEAD_MS).toISOString(),
		"--json",
	);

	const out = JSON.parse(r.stdout);
	expect(out.refusals.map((f: { line: string }) => f.line)).toEqual([
		"refused: rotated away",
		"refused: still live",
	]);
	expect(out.absentLogs).not.toContain(path.join(markers, ".lander.log"));
});
