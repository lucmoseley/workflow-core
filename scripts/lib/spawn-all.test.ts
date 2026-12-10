// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnAllSync } from "./spawn-all.js";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0))
		fs.rmSync(d, { recursive: true, force: true });
});

const buildNode = (script: string) => ({
	file: process.execPath,
	args: ["-e", script],
});

const markDir = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spawn-all-"));
	dirs.push(dir);
	return dir;
};

// guess: far past a node start, #4297
const WAIT_CEILING_MS = 20_000;
// guess, #7020: a hang far past the kill below
const HANG_MS = 60_000;
// guess, #7020: far past a node start, so the kill meets a running child
const KILL_AFTER_MS = 200;
// guess, #7020: past a pipe buffer, so the write meets EPIPE
const PAST_PIPE_BUFFER_BYTES = 1024 * 1024;
const markThenWait = (dir: string, mine: string, count: number) => `
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(path.join(dir, mine))}, "");
const end = Date.now() + ${WAIT_CEILING_MS};
while (fs.readdirSync(${JSON.stringify(dir)}).length < ${count}) {
	if (Date.now() > end) process.exit(1);
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}`;

describe("spawnAllSync (#4297)", () => {
	it.skipIf(os.availableParallelism() < 2)(
		"returns each child's status and output in the jobs' order, whichever finishes first",
		() => {
			const dir = markDir();
			const r = spawnAllSync([
				buildNode(
					`${markThenWait(dir, "first", 2)}\nprocess.stdout.write("first")`,
				),
				buildNode(
					`${markThenWait(dir, "second", 1)}\nprocess.stderr.write("why"); process.exit(3)`,
				),
				{
					...buildNode(`process.stdout.write(process.env.SIDE ?? "unset")`),
					env: { ...process.env, SIDE: "baseline" },
				},
			]);
			expect(r).toEqual([
				{ status: 0, signal: null, stdout: "first", stderr: "" },
				{ status: 3, signal: null, stdout: "", stderr: "why" },
				{ status: 0, signal: null, stdout: "baseline", stderr: "" },
			]);
		},
	);

	it("reports a child that cannot start as spawnSync does, with a null status and an error", () => {
		const [r] = spawnAllSync([
			{ file: "/nonexistent/spawn-all-probe", args: [] },
		]);
		expect(r?.status).toBeNull();
		expect(r?.error?.message).toContain("ENOENT");
	});

	it.skipIf(os.availableParallelism() < 2)(
		"runs two children at once, each waiting on the other's mark",
		() => {
			const dir = markDir();
			const r = spawnAllSync([
				buildNode(markThenWait(dir, "a", 2)),
				buildNode(markThenWait(dir, "b", 2)),
			]);
			expect(r.map((x) => x.status)).toEqual([0, 0]);
		},
	);

	it("feeds a job's input on its stdin (#7020)", () => {
		const [r] = spawnAllSync([
			{
				...buildNode(
					`process.stdout.write(require("node:fs").readFileSync(0, "utf8"))`,
				),
				input: '{"hook_event_name":"Stop"}',
			},
		]);
		expect(r?.stdout).toBe('{"hook_event_name":"Stop"}');
	});

	it("kills a job past its timeout and reports the signal (#7020)", () => {
		const [r] = spawnAllSync([
			{
				...buildNode(`setTimeout(() => {}, ${HANG_MS})`),
				timeoutMs: KILL_AFTER_MS,
			},
		]);
		expect(r?.status).toBeNull();
		expect(r?.signal).toBe("SIGKILL");
	});

	it("takes a child that never reads its input as finished, not failed (#7020)", () => {
		const [r] = spawnAllSync([
			{
				...buildNode("process.exit(0)"),
				input: "x".repeat(PAST_PIPE_BUFFER_BYTES),
			},
		]);
		expect(r).toEqual({ status: 0, signal: null, stdout: "", stderr: "" });
	});

	it("starts no process for an empty list", () => {
		expect(spawnAllSync([])).toEqual([]);
	});
});
