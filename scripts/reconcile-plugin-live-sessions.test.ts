// @vitest-environment node
// full-sweep-only: #5528

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decline, setPendingConsent } from "./lib/adopter-consent.js";
import {
	type Fixture,
	fixture,
	procFixture,
	readClaudeCalls,
	readConsentOf,
	readReportOutcome,
	readRotations,
	SCRIPT,
	sessionEnd,
	sessionEnv,
	setUpReconcileCleanup,
	writeJson,
} from "./lib/reconcile-plugin-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

setUpReconcileCleanup();

describe("reconcile-plugin.js's live-session count (#247)", () => {
	function consenting(configName?: string) {
		const at = fixture({
			pinRef: "v2.0.0",
			installedVersion: "1.0.0",
			configName,
		});
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		return at;
	}

	it("reads argv[0], so a versioned binary counts and a mere mention does not", () => {
		const at = consenting();
		const procs = procFixture(
			at,
			[
				{ pid: "100", args: "claude --resume" },
				{
					pid: "101",
					args: "/home/x/.local/share/claude/versions/2.1.278 -p hi",
				},
				{
					pid: "102",
					args: "grep -r claude /home/x/.local/share/claude/versions/",
				},
				{ pid: "103", args: "node scripts/reconcile-plugin.js --session-end" },
			].map((r) => ({ ...r, configDir: at.configDir })),
		);
		const got = sessionEnd(at, procs);
		expect(got.text).toContain("2 other Claude session(s)");
		expect(got.text).toContain("(pid 100, 101)");
		expect(readRotations(at)).toEqual([]);
	});

	it("counts only the sessions under the same config dir, excluding this one's own ancestry", () => {
		const at = consenting();
		const other = path.join(at.tmp, "other-config");
		const self = String(process.pid);
		const procs = procFixture(at, [
			{ pid: "200", args: "claude", configDir: at.configDir },
			{ pid: "201", args: "claude", configDir: other },
			{ pid: "202", args: "claude", configDir: at.configDir, ppid: "1" },
			{ pid: self, args: "claude", configDir: at.configDir, ppid: "202" },
		]);
		const got = sessionEnd(at, procs);
		expect(got.text).toContain("1 other Claude session(s)");
		expect(got.text).toContain("(pid 200)");
	});

	it("rotates where the only sessions live are this one's own ancestry and another config dir's", () => {
		const at = consenting();
		const self = String(process.pid);
		const procs = procFixture(at, [
			{ pid: "201", args: "claude", configDir: path.join(at.tmp, "other") },
			{ pid: "202", args: "claude", configDir: at.configDir, ppid: "1" },
			{ pid: self, args: "claude", configDir: at.configDir, ppid: "202" },
		]);
		const got = sessionEnd(at, procs);
		expect(got.text).not.toContain("deferring");
		expect(
			readRotations(at).filter((c) => c.includes("marketplace add")),
		).toHaveLength(1);
	});

	it("counts a process whose environ cannot be read, rather than assuming it is somebody else's", () => {
		const at = consenting();
		const procs = procFixture(at, [
			{ pid: "300", args: "claude", configDir: path.join(at.tmp, "other") },
		]);
		fs.rmSync(path.join(procs.WFC_PROC, "300", "environ"));
		expect(sessionEnd(at, procs).text).toContain("(pid 300)");
	});

	function sparePair(at: Fixture, spareCwd: string) {
		const dir = "/tmp/cc-daemon-1000/abc/spare";
		const bin = "/home/x/.local/share/claude/versions/2.1.312";
		return [
			{ pid: "500", args: "claude daemon run" },
			{
				pid: "501",
				args: `${bin} bg-pty-host --bg-pty-host ${dir}/k7Q2.pty.sock 200 50`,
				ppid: "500",
			},
			{
				pid: "502",
				args: `claude bg-spare --bg-spare ${dir}/k7Q2.claim.sock`,
				ppid: "501",
				cwd: spareCwd,
			},
		].map((r) => ({ ...r, configDir: at.configDir }));
	}

	it("rotates where the only other Claude processes are the daemon and its idle spare pair (#4741)", () => {
		const at = consenting();
		const procs = procFixture(
			at,
			sparePair(at, "/tmp/cc-daemon-1000/abc/spare"),
		);
		const got = sessionEnd(at, procs);
		expect(got.text).not.toContain("deferring");
		expect(
			readRotations(at).filter((c) => c.includes("marketplace add")),
		).toHaveLength(1);
	});

	it("defers on a claimed spare pair, counting it one session and naming both halves (#4741)", () => {
		const at = consenting();
		const procs = procFixture(at, sparePair(at, at.root));
		const got = sessionEnd(at, procs);
		expect(got.text).toContain("1 other Claude session(s)");
		expect(got.text).toContain("(pid 501+502)");
		expect(readRotations(at)).toEqual([]);
	});

	it("falls back to ~/.claude for a session that exported no config dir", () => {
		const at = consenting(".claude");
		const procs = procFixture(at, [
			{ pid: "400", args: "claude" },
			{ pid: "401", args: "claude", configDir: path.join(at.tmp, "other") },
		]);
		const got = sessionEnd(at, procs);
		expect(got.text).toContain("1 other Claude session(s)");
		expect(got.text).toContain("(pid 400)");
	});
});

describe("reconcile-plugin.js's command line", () => {
	function handRun(at: Fixture) {
		const env = sessionEnv(at);
		delete env.CLAUDE_PLUGIN_ROOT;
		const r = runInProcess(SCRIPT, ["--session-end"], { env });
		expect(r.status).toBe(0);
		return r;
	}

	it.each([
		["no-plugin", "set CLAUDE_PLUGIN_ROOT", null],
		[
			"no-pin",
			"pins no git-sourced plugin",
			(at: Fixture) =>
				writeJson(path.join(at.root, ".claude", "settings.json"), {}),
		],
		[
			"declined",
			"declined the pinned tag",
			(at: Fixture) => decline(at.root, "v2.0.0", { configDir: at.configDir }),
		],
		["no-consent", "no consent is pending", null],
	])(
		"says on stderr why a hand run stopped at %s (#4741)",
		(stop, why, arrange) => {
			const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
			if (stop !== "no-plugin")
				fs.cpSync(
					path.join(at.pluginRoot, ".claude-plugin"),
					path.join(at.root, ".claude-plugin"),
					{ recursive: true },
				);
			if (stop !== "no-consent")
				setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
			arrange?.(at);
			const r = handRun(at);
			expect(r.stderr).toContain("reconcile-plugin: stopped — ");
			expect(r.stderr).toContain(why);
			expect(r.stdout).toBe("");
			expect(readClaudeCalls(at)).toEqual([]);
			expect(readReportOutcome(at)).toBeNull();
		},
	);

	it("does nothing at all without the flag", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const r = runInProcess(SCRIPT, [], { env: sessionEnv(at) });
		expect(r.stdout).toBe("");
		expect(r.status).toBe(0);
		expect(readClaudeCalls(at)).toEqual([]);
		expect(readConsentOf(at, "v2.0.0")).not.toBeNull();
	});
});
