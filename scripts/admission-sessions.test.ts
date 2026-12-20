// @vitest-environment node

import os from "node:os";
import { describe, expect, it } from "vitest";
import {
	idleAt,
	type Machine,
	mbKb,
	run,
} from "./lib/admission-machine-testkit.ts";
import { SELF } from "./lib/admission-testkit.ts";

describe("the session ceiling (#2141)", () => {
	const roomy = 20_000;
	const hosts = (n: number) =>
		Array.from(
			{ length: n },
			(_, i) => `${900 + i} 1000 claude bg-pty-host --session x${i}`,
		);

	it("caps memory's slots at the ceiling less the session hosts running", () => {
		const r = run({ mb: roomy, psLines: hosts(3), sessionCeiling: "5" });
		expect(r.json.memorySlots).toBeGreaterThan(2);
		expect(r.json.slots).toBe(2);
		expect(r.json.cpu).toEqual({
			ceiling: 5,
			sessions: 3,
			idleSpares: 0,
			slots: 2,
			full: false,
			unknown: null,
		});
		expect(r.json.reason).toMatch(
			/^3 session\(s\) running on the machine against the 5-session CPU ceiling \(#2141\), so 2 slot\(s\); were it not for the CPU, /,
		);
		expect(r.status).toBe(0);
	});

	it("counts hosts the session listing does not name", () => {
		const r = run({
			mb: roomy,
			sessions: [SELF],
			psLines: hosts(4),
			sessionCeiling: "5",
		});
		expect(r.json.cpu.sessions).toBe(4);
		expect(r.json.slots).toBe(1);
	});

	it("names how many of the hosts are an idle spare's", () => {
		const r = run({
			mb: roomy,
			psLines: [
				...hosts(2),
				"950 1000 claude bg-spare --bg-spare /tmp/x/spare/ab.claim.sock",
				"951 1000 claude bg-pty-host --bg-pty-host /tmp/x/spare/ab.pty.sock",
			],
			cwds: idleAt("950"),
			sessionCeiling: "5",
			json: false,
		});
		expect(r.stdout).toMatch(
			/^ {2}cpu slots {8}3 session\(s\) running on the machine \(1 of them an idle spare\) against the 5-session CPU ceiling \(#2141\), so 2 slot\(s\)$/m,
		);
	});

	it("leaves out a host whose daemon has gone, and any other claude process", () => {
		const r = run({
			mb: roomy,
			psLines: [
				...hosts(2),
				"950 1000 claude bg-spare --bg-spare /tmp/d/spare/ab.claim.sock",
				"951 1000 node bg-pty-host",
			],
			parents: { "901": "1" },
			sessionCeiling: "5",
		});
		expect(r.json.cpu.sessions).toBe(1);
	});

	it("leaves memory's reason alone where the ceiling does not bind", () => {
		const r = run({
			mb: 500,
			sessions: [SELF, "other"],
			psLines: hosts(2),
			sessionCeiling: "5",
		});
		expect(r.json.slots).toBe(0);
		expect(r.json.reason).not.toMatch(/#2141/);
	});

	it("holds — exit 1 — at the ceiling, on a `cpu sessions` line saying when it is the only hold", () => {
		const text = (m: Machine) =>
			run({
				sessions: [SELF, "a"],
				psLines: hosts(2),
				sessionCeiling: "2",
				...m,
				json: false,
			});
		const sole = text({ mb: roomy });
		expect(sole.status).toBe(1);
		expect(sole.stdout).toMatch(
			/^cpu sessions\s+2 session\(s\) running on the machine against the 2-session CPU ceiling \(#2141\), so 0 slot\(s\) — the only hold$/m,
		);
		const both = text({ mb: 500 });
		expect(both.stdout).toMatch(/^cpu sessions\s+.*so 0 slot\(s\)$/m);
		expect(both.stdout).not.toMatch(/the only hold/);
	});

	it("holds the guaranteed slot too", () => {
		const r = run({
			mb: 100,
			sessions: [SELF],
			psLines: hosts(1),
			sessionCeiling: "1",
		});
		expect(r.json.memorySlots).toBe(1);
		expect(r.json.slots).toBe(0);
		expect(r.json.cpuIsSoleHold).toBe(true);
	});

	it("caps nothing at WFC_SESSION_CEILING=0, saying so in the breakdown and nowhere else", () => {
		const r = run({ mb: roomy, psLines: hosts(3), sessionCeiling: "0" });
		expect(r.json.slots).toBe(r.json.memorySlots);
		const out = run({
			psLines: hosts(3),
			sessionCeiling: "0",
			json: false,
		}).stdout;
		expect(out).toMatch(/^ {2}cpu slots {8}none capped — no session ceiling/m);
		expect(out).not.toMatch(/^cpu sessions/m);
		const limbOnly = run({
			mb: null,
			sessionCeiling: "0",
			args: ["--load-only"],
			json: false,
		});
		expect(limbOnly.status).toBe(0);
		expect(limbOnly.stdout).toBe("");
	});

	it("prints the cpu slots beside the slot arithmetic", () => {
		const { stdout } = run({
			mb: roomy,
			psLines: hosts(2),
			sessionCeiling: "3",
			json: false,
		});
		expect(stdout).toMatch(
			/^ {2}slot arithmetic .*, capped to 1 by the cpu slots below\n {2}cpu slots {8}2 session\(s\) running on the machine against the 3-session CPU ceiling \(#2141\), so 1 slot\(s\)$/m,
		);
	});

	it("holds under --load-only too, and says when the count is unread", () => {
		const held = run({
			mb: null,
			psLines: hosts(2),
			sessionCeiling: "2",
			args: ["--load-only"],
			json: false,
		});
		expect(held.status).toBe(1);
		expect(held.stdout).toMatch(/^cpu sessions\s+.*— the only hold$/m);
		const unread = run({
			mb: null,
			psFails: true,
			sessionCeiling: "2",
			args: ["--load-only"],
			json: false,
		});
		expect(unread.status).toBe(0);
		expect(unread.stdout).toMatch(/^cpu sessions\s+unknown — ps unreadable/m);
	});
});

describe("the unlisted row (#3322)", () => {
	const pairs = [
		"111 300000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
		"110 100000 claude bg-pty-host --bg-pty-host /tmp/x/spare/abc.pty.sock 200 50 --",
		"120 50000 node vitest",
		"333 300000 claude bg-spare --bg-spare /tmp/x/spare/def.claim.sock",
		"332 100000 claude bg-pty-host --bg-pty-host /tmp/x/spare/def.pty.sock 200 50 --",
	];
	const unlisted = (environs: Record<string, string[]> = {}, m: Machine = {}) =>
		run({
			mb: 4000,
			sessions: [SELF],
			psLines: pairs,
			pss: {
				"111": mbKb(300),
				"110": mbKb(100),
				"120": mbKb(50),
				"333": mbKb(10),
				"332": mbKb(10),
			},
			parents: { "120": "111" },
			cwds: { "111": "/home/u/repo", ...idleAt("333") },
			environs,
			...m,
		});

	it.each([
		[
			"CLAUDE_CONFIG_DIR, $HOME shown as ~",
			{ "111": ["PATH=/bin", `CLAUDE_CONFIG_DIR=${os.homedir()}/.claude-b`] },
			"~/.claude-b",
		],
		[
			"~/.claude where CLAUDE_CONFIG_DIR is absent",
			{ "111": ["PATH=/bin"] },
			"~/.claude",
		],
		[
			"~/.claude where CLAUDE_CONFIG_DIR is set empty (#7387)",
			{ "111": ["PATH=/bin", "CLAUDE_CONFIG_DIR="] },
			"~/.claude",
		],
		["the socket dir's hash id where environ will not read", {}, "x"],
	])(
		"sums a claimed unlisted pair and its tree, labelled %s",
		(_, environs, label) => {
			const { json } = unlisted(environs);
			expect(json.memory.unlisted).toEqual({
				count: 1,
				mb: 450,
				unknown: null,
				dirs: [{ dir: label, count: 1 }],
			});
			expect(json.memory.pool.mb).toBe(20);
		},
	);

	it("labels a pair naming no claim socket by its socket id where environ will not read", () => {
		const { json } = unlisted(
			{},
			{
				psLines: [
					"111 300000 claude bg-spare /tmp/x/spare/abc.claim.sock",
					"110 100000 claude bg-pty-host --bg-pty-host /tmp/x/spare/abc.pty.sock 200 50 --",
				],
			},
		);
		expect(json.memory.unlisted.dirs).toEqual([{ dir: "abc", count: 1 }]);
	});

	it("takes the unlisted pids out of everything else, so the rows sum once", () => {
		const { json } = unlisted();
		const m = json.memory;
		expect(
			m.free.mb +
				m.live.mb +
				m.finished.mb +
				m.pool.mb +
				m.unlisted.mb +
				m.other.mb,
		).toBe(m.totalMb);
		expect(m.other.largest.map((p: { pid: string }) => p.pid)).not.toContain(
			"111",
		);
		expect(m.other.largest.map((p: { pid: string }) => p.pid)).not.toContain(
			"120",
		);
	});

	it("prints the row with its config dirs", () => {
		const { stdout } = unlisted({ "111": ["PATH=/bin"] }, { json: false });
		expect(stdout).toContain(
			"  unlisted         1 session(s), 450 MB PSS — ~/.claude 1",
		);
	});

	it("reads none where the listing names the claimed pair", () => {
		const { json } = unlisted({}, { sessions: [SELF, "other@111"] });
		expect(json.memory.unlisted).toEqual({
			count: 0,
			mb: 0,
			unknown: null,
			dirs: [],
		});
		expect(json.memory.live.mb).toBe(450);
	});

	it("reads unknown where the listing was refused, as working does", () => {
		const { json } = unlisted({}, { agentsRaw: "not json" });
		expect(json.memory.unlisted.unknown).toMatch(/^session listing: /);
		expect(json.memory.unlisted.mb).toBeNull();
		expect(json.memory.other.mb).toBeNull();
	});

	it("reads unknown where the listing is empty and unvouched, never every claimed pair as unlisted (#3504)", () => {
		const { json } = unlisted({}, { sessions: [], self: "" });
		expect(json.memory.unlisted).toEqual({
			count: null,
			mb: null,
			unknown: expect.stringMatching(/^session listing: empty and unvouched/),
			dirs: [],
		});
		expect(json.memory.other.mb).toBeNull();
	});

	it("reads none where the listing is empty and unvouched but no pair is claimed (#3504)", () => {
		const { json } = unlisted(
			{},
			{ sessions: [], self: "", cwds: idleAt("111", "333") },
		);
		expect(json.memory.unlisted).toEqual({
			count: 0,
			mb: 0,
			unknown: null,
			dirs: [],
		});
		expect(json.memory.other.mb).not.toBeNull();
	});
});

describe("session counting reads argv[0], never comm", () => {
	it("counts a backgrounded session whose comm is a version number", () => {
		const { json } = run({
			psLines: [
				"2.0.14 /home/u/.local/share/claude/versions/2.0.14 --continue",
				"node /usr/bin/node other.js",
			],
		});
		expect(json.processes).toBe(1);
	});

	it("counts the launcher-path and bare-name shapes too, and nothing else", () => {
		const { json } = run({
			psLines: [
				"claude claude",
				"claude /home/u/.local/bin/claude --print",
				"2.0.14 /home/u/.local/share/claude/versions/2.0.14",
				"node /usr/bin/node scripts/pick-next.js",
				"bash /bin/bash",
			],
		});
		expect(json.processes).toBe(3);
	});
});
