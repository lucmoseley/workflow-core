// @vitest-environment node

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sessionsOff, sparePairs } from "./claude-sessions.js";
import { GIT_TIMEOUT_MS } from "./git.js";
import { writeCwd } from "./proc-fake.ts";
import { writePsStub } from "./ps-stub.ts";

const LIB = path.resolve(__dirname, "claude-sessions.sh");

let dir: string;
let proc: string;
let spareDir: string;

beforeAll(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-sessions-"));
	proc = path.join(dir, "proc");
	spareDir = path.join(dir, "spare");
	fs.mkdirSync(spareDir);
	writeCwd(proc, "31", spareDir);
	writeCwd(proc, "32", spareDir);
	writeCwd(proc, "33", dir);
});

afterAll(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function countSh(rows: string[], column?: number, root = proc): string {
	return execFileSync(
		"bash",
		["-c", `source "$1"; wfc_session_count ${column ?? ""}`, "_", LIB],
		{
			input: `${rows.join("\n")}\n`,
			encoding: "utf8",
			env: { ...process.env, WFC_PROC: root },
		},
	).trim();
}

const countJs = (rows: string[]): string => {
	vi.stubEnv("WFC_PROC", proc);
	try {
		return String(sessionsOff(writePsStub(dir, rows), GIT_TIMEOUT_MS));
	} finally {
		vi.unstubAllEnvs();
	}
};

const host = (pid: number, sock: string) =>
	`${pid} 1 claude bg-pty-host --bg-pty-host ${spareDir}/${sock}.pty.sock 200 50`;
const child = (pid: number, ppid: number, sock: string) =>
	`${pid} ${ppid} claude bg-spare --bg-spare ${spareDir}/${sock}.claim.sock`;

describe.each([
	["wfc_session_count", countSh],
	["sessionsOff", countJs],
])("%s", (_name, count) => {
	it("leaves out a host whose bg-spare still sits in its claim socket's directory (#1798)", () => {
		const rows = [host(10, "a"), child(999_999, 10, "a")];
		rows.push(host(20, "b"), child(31, 20, "b"));
		expect(count(rows)).toBe("1");
	});

	it("takes one host off at most, however many unclaimed spares it lists", () => {
		const rows = [host(10, "a"), host(20, "b")];
		rows.push(child(31, 10, "a"), child(32, 10, "a"));
		expect(count(rows)).toBe("1");
	});

	it("counts a host whose bg-spare runs in another directory, as a claimed one does", () => {
		expect(count([host(10, "a"), child(33, 10, "a")])).toBe("1");
	});

	it("subtracts nothing for a spare whose parent is no host", () => {
		expect(count([host(10, "a"), child(31, 1, "b")])).toBe("1");
	});

	it("counts every Claude argv[0] shape and nothing else", () => {
		expect(
			count([
				"1 0 /home/u/.local/share/claude/versions/2.1.234 bg-pty-host --job a",
				"2 0 C:\\Users\\u\\claude.exe bg-pty-host --job b",
				"3 0 claude agents --json",
				"4 0 /bin/bash -c ps -eo args= | grep bg-pty-host",
			]),
		).toBe("2");
	});

	it("prints 0 on no input", () => {
		expect(count([])).toBe("0");
	});
});

describe("sessionsOff", () => {
	it("counts the Claude hosts off the ps it is given, under its caller's timeout (#1305)", () => {
		const ps = writePsStub(dir, [
			"1 0 /home/u/.local/share/claude/versions/2.1.234 bg-pty-host --job a",
			"2 0 C:\\Users\\u\\claude.exe bg-pty-host --job b",
			"3 2 claude bg-spare",
			"4 0 vim bg-pty-host",
		]);
		expect(sessionsOff(ps, GIT_TIMEOUT_MS)).toBe(2);
	});

	it("answers null where the ps fails or is absent", () => {
		const ps = writePsStub(dir, [], { name: "ps-failing", fails: true });
		expect(sessionsOff(ps, GIT_TIMEOUT_MS)).toBeNull();
		expect(sessionsOff(path.join(dir, "absent"), GIT_TIMEOUT_MS)).toBeNull();
	});
});

describe("wfc_session_count", () => {
	it("reads argv from the column it is told, past an rss column", () => {
		expect(countSh(["10 1 524288 claude bg-pty-host --job x"], 4)).toBe("1");
	});

	it.skipIf(!fs.existsSync("/proc/self/cwd"))(
		"compares a live spare's kernel cwd link by inode",
		() => {
			const real = fs.realpathSync(spareDir);
			const sleeper = spawn("sleep", ["60"], { cwd: real, stdio: "ignore" });
			try {
				const pid = sleeper.pid as number;
				expect(countSh([host(10, "a"), child(pid, 10, "a")], 3, "")).toBe("0");
			} finally {
				sleeper.kill("SIGKILL");
			}
		},
	);
});

describe("sparePairs", () => {
	const sp = "/tmp/d/spare";
	const cwds: Record<string, string> = { "11": sp, "21": "/home/u/repo" };
	const read = (pid: string) => cwds[pid] ?? null;
	const pair = (pid: number, id: string) => [
		{
			pid: String(pid),
			args: `claude bg-pty-host --bg-pty-host ${sp}/${id}.pty.sock`,
		},
		{
			pid: String(pid + 1),
			args: `claude bg-spare --bg-spare ${sp}/${id}.claim.sock`,
		},
	];
	const idleOf = (procs: { pid: string; args: string }[]) =>
		Object.fromEntries(sparePairs(procs, read).map((p) => [p.socket, p.idle]));

	it("reads a pair idle only while its bg-spare sits in its claim socket's directory", () => {
		expect(idleOf([...pair(10, "a"), ...pair(20, "b")])).toEqual({
			a: true,
			b: false,
		});
	});

	it("reads a pair claimed where its cwd will not read, or it has no bg-spare half", () => {
		expect(idleOf([...pair(30, "c"), pair(10, "d")[0]])).toEqual({
			c: false,
			d: false,
		});
	});

	it("groups both halves under one socket id and skips any argv[0] not Claude's", () => {
		const pairs = sparePairs(
			[...pair(10, "a"), { pid: "99", args: `awk ${sp}/a.claim.sock` }],
			read,
		);
		expect(pairs.map((p) => p.pids)).toEqual([["10", "11"]]);
	});
});
