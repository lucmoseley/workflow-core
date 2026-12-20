// @vitest-environment node

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	check,
	expectMidCommand,
	FAST,
	KILLED_LIFETIME_S,
	QUICK_BEAT,
	readKillLines,
	readWatcherPids,
	root,
	run,
	runFile,
	SCRIPT,
	spawnDetached,
	untilPublished,
	untilVerdict,
} from "./lib/bg-run-testkit.ts";
import { type GateDenial, waitForGate } from "./lib/gate-wait.js";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("the kill record (mantahostels#2662)", () => {
	it("appends nothing for a run that finishes cleanly", () => {
		run(["run", "clean", "sh", "-c", "exit 0"]);
		check("clean");
		expect(existsSync(join(root, "kills.jsonl"))).toBe(false);
	});

	it("appends one record, with the field shapes the ticket asks for, on a killed run", async () => {
		const child = spawn(
			SCRIPT,
			["run", "recorded", "sleep", KILLED_LIFETIME_S],
			{
				env: buildEnv(QUICK_BEAT),
			},
		);
		await waitUntil(
			"the first memory sample",
			() => runFile("recorded", "mem") !== "",
		);
		expectMidCommand("recorded", child.pid);
		child.kill("SIGKILL");
		expect((await untilVerdict("recorded")).status).toBe(1);

		const lines = readKillLines();
		expect(lines).toHaveLength(1);
		const rec = lines[0];
		expect(rec.name).toBe("recorded");
		expect(rec.reason).toBe("stale-beat");
		expect(Number.isFinite(Number(rec.elapsed_s))).toBe(true);
		expect(Number(rec.elapsed_s)).toBeGreaterThanOrEqual(0);
		expect(["passed", "waiting", "n/a"]).toContain(rec.queue_state);
		expect(typeof rec.out_bytes).toBe("number");
		expect(rec.out_exists).toBe(true);
		expect(Number.isFinite(Number(rec.mem_available_mb))).toBe(true);
		expect(Number.isFinite(Number(rec.rss_kb))).toBe(true);
		expect(Number(rec.rss_kb)).toBeGreaterThan(0);
		expect(rec.rss_truncated).toBe("false");
		expect(rec.signal).toBe("unknown");
	});

	it("records elapsed_s against the beat's death time, not against whenever check happens to run", async () => {
		const dir = join(root, "late-checked");
		mkdirSync(dir, { recursive: true });
		const launched = Math.floor(Date.now() / 1000) - 600;
		const died = launched + 3;
		writeFileSync(join(dir, "started"), `${launched}\n`);
		writeFileSync(join(dir, "out"), "");
		writeFileSync(join(dir, "beat"), "");
		utimesSync(join(dir, "beat"), died, died);

		check("late-checked");
		const rec = readKillLines().find((l) => l.name === "late-checked");
		expect(rec).toBeDefined();
		expect(Number(rec.elapsed_s)).toBe(died - launched);
	});

	it("sources the death epoch from the beat, and states the heartbeat that bounds it", async () => {
		const before = Math.floor(Date.now() / 1000);
		const child = spawn(SCRIPT, ["run", "epochs", "sleep", KILLED_LIFETIME_S], {
			env: buildEnv(),
		});
		await untilPublished("epochs");
		expectMidCommand("epochs", child.pid);
		child.kill("SIGKILL");
		expect((await untilVerdict("epochs")).status).toBe(1);

		const rec = readKillLines().find((l) => l.name === "epochs");
		expect(rec).toBeDefined();
		expect(rec.death_epoch_source).toBe("beat");
		expect(Number(rec.started_epoch)).toBeGreaterThanOrEqual(before);
		expect(Number(rec.death_epoch)).toBeGreaterThanOrEqual(
			Number(rec.started_epoch),
		);
		expect(Number(rec.death_epoch)).toBeLessThanOrEqual(
			Math.floor(Date.now() / 1000),
		);
		expect(Number(rec.death_epoch) - Number(rec.started_epoch)).toBe(
			Number(rec.elapsed_s),
		);
		expect(rec.heartbeat_s).toBe(Number(FAST.WFC_BG_HEARTBEAT_S));
	});

	it("never dates a death before its launch, for a run killed before its first re-touch (#2674)", async () => {
		const launched = Math.floor(Date.now() / 1000) + 60;
		const { pid } = spawnDetached(
			["run", "ordered", "sleep", KILLED_LIFETIME_S],
			buildEnv({
				WFC_BG_NOW: `${launched}+`,
				WFC_BG_HEARTBEAT_S: "60",
			}),
		);
		try {
			await untilPublished("ordered");
			expectMidCommand("ordered", pid);
			process.kill(-pid, "SIGKILL");
			const got = check("ordered", { WFC_BG_NOW: String(launched + 60) });
			expect(got.status).toBe(1);
			const rec = readKillLines().find((l) => l.name === "ordered");
			expect(rec).toBeDefined();
			expect(Number(rec.started_epoch)).toBeGreaterThan(launched);
			expect(Number(rec.death_epoch)).toBeGreaterThanOrEqual(
				Number(rec.started_epoch),
			);
			expect(Number(rec.elapsed_s)).toBeGreaterThanOrEqual(0);
		} finally {
			for (const watcher of readWatcherPids(runFile("ordered", "token"))) {
				process.kill(Number(watcher), "SIGKILL");
			}
		}
	});

	it("takes the death epoch from the beat's mtime on check's own stale-beat path", () => {
		const dir = join(root, "stale-by-hand");
		mkdirSync(dir, { recursive: true });
		const launched = Math.floor(Date.now() / 1000) - 600;
		const died = launched + 420;
		writeFileSync(join(dir, "started"), `${launched}\n`);
		writeFileSync(join(dir, "out"), "");
		writeFileSync(join(dir, "beat"), "");
		utimesSync(join(dir, "beat"), died, died);

		check("stale-by-hand");
		const rec = readKillLines().find((l) => l.name === "stale-by-hand");
		expect(rec).toBeDefined();
		expect(rec.reason).toBe("stale-beat");
		expect(rec.death_epoch_source).toBe("beat");
		expect(Number(rec.death_epoch)).toBe(died);
		expect(Number(rec.started_epoch)).toBe(launched);
		expect(Number(rec.elapsed_s)).toBe(died - launched);
	});

	it("falls back to the recorder's own clock, saying so, where there was no beat to read", () => {
		const before = Math.floor(Date.now() / 1000);
		const dir = join(root, "no-beat-epochs");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "out"), "");
		check("no-beat-epochs");
		const rec = readKillLines().find((l) => l.name === "no-beat-epochs");
		expect(rec).toBeDefined();
		expect(rec.reason).toBe("before-first-beat");
		expect(rec.death_epoch_source).toBe("clock");
		expect(Number(rec.death_epoch)).toBeGreaterThanOrEqual(before);
		expect(Number(rec.death_epoch)).toBeLessThanOrEqual(
			Math.floor(Date.now() / 1000),
		);
		expect(rec.started_epoch).toBe("unknown");
		expect(rec.elapsed_s).toBe("unknown");
	});

	it("records 'before-first-beat' as its own reason, distinct from a stale beat", () => {
		const dir = join(root, "no-beat-yet-2");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "out"), "");
		check("no-beat-yet-2");
		const lines = readKillLines();
		expect(lines).toHaveLength(1);
		expect(lines[0].reason).toBe("before-first-beat");
	});

	it("reads the queue state off the command's own '--queue' output", () => {
		const dir = join(root, "queued");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "out"),
			"--queue: a suite is already running; waiting for it\n",
		);
		check("queued");
		const lines = readKillLines();
		expect(lines).toHaveLength(1);
		expect(lines[0].queue_state).toBe("waiting");
	});

	it("reads the gate-timeout escape ('running anyway') as passed, not waiting", () => {
		const dir = join(root, "gate-timeout");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "out"),
			"--queue: a suite is already running; waiting for it\n" +
				"--queue: gate still closed after 300s — running anyway\n",
		);
		check("gate-timeout");
		const lines = readKillLines();
		expect(lines).toHaveLength(1);
		expect(lines[0].queue_state).toBe("passed");
	});

	it.each<[string, GateDenial]>([
		["memory-limb", { limb: "memory", mb: 900, rungMb: 3250 }],
		["count-limb", { limb: "count" }],
	])("reads a %s timeout as refused, not waiting", async (limb, denial) => {
		const name = `gate-refused-${limb}`;
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		const said: string[] = [];
		await waitForGate({
			gate: () => denial,
			timeoutMs: 0,
			admit: () => "admitted",
			out: { write: (s: string) => said.push(s) },
		});
		writeFileSync(
			join(dir, "out"),
			`--queue: a suite is already running; waiting for it\n${said.join("")}`,
		);
		check(name);
		const lines = readKillLines();
		expect(lines).toHaveLength(1);
		expect(lines[0].queue_state).toBe("refused");
	});

	it("escapes a quote in the run's own name so the line still parses as JSON", () => {
		const dir = join(root, 'weird"name');
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "out"), "");
		check('weird"name');
		const lines = readKillLines();
		expect(lines).toHaveLength(1);
		expect(lines[0].name).toBe('weird"name');
	});

	it("does not duplicate the record when the same killed run is checked twice", async () => {
		const child = spawn(
			SCRIPT,
			["run", "checked-twice", "sleep", KILLED_LIFETIME_S],
			{
				env: buildEnv(QUICK_BEAT),
			},
		);
		await untilPublished("checked-twice");
		expectMidCommand("checked-twice", child.pid);
		child.kill("SIGKILL");
		expect((await untilVerdict("checked-twice")).status).toBe(1);

		check("checked-twice");
		const lines = readKillLines().filter((l) => l.name === "checked-twice");
		expect(lines).toHaveLength(1);
	});
});
