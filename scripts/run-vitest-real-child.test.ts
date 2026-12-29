// @vitest-environment node

import { spawn as realSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildIsolatedEnv } from "./lib/admission-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { closeCodeOf } from "./lib/process-fixture.ts";
import {
	dirs,
	isolateEach,
	REAL_CHILD_TIMEOUT_MS,
	REPO_ROOT,
	WHOLE,
} from "./lib/run-vitest-testkit.ts";
import { LANDER_RUN } from "./lib/session-id.js";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import { dirPath } from "./lib/test-log.js";

isolateEach();

describe("a real subprocess, piped and read slowly", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	it("delivers every byte before the process exits, even where the reader lags behind", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runvitest-real-"));
		dirs.push(dir);
		const bin = path.join(dir, "fake-vitest.js");
		const body = Array.from({ length: 4000 }, (_, i) =>
			`line ${i}`.padEnd(120, "x"),
		).join("\n");
		fs.writeFileSync(
			bin,
			[
				"#!/usr/bin/env node",
				`process.stdout.write(${JSON.stringify(`${body}\n`)});`,
				'process.stdout.write("MARKER_END_OF_OUTPUT\\n");',
				"process.exitCode = 7;",
				"",
			].join("\n"),
		);
		fs.chmodSync(bin, 0o755);
		const config = path.join(dir, "config");
		fs.mkdirSync(config);

		const child = realSpawn(
			process.execPath,
			[path.join(__dirname, "run-vitest.js"), ...WHOLE],
			{
				env: {
					...process.env,
					...buildIsolatedEnv(dir),
					WFC_RUN_VITEST_BIN: bin,
					CLAUDE_PROJECT_DIR: dir,
					CLAUDE_CONFIG_DIR: config,
				},
				stdio: ["ignore", "pipe", "ignore"],
			},
		);

		const closed = closeCodeOf(child);

		let received = "";
		child.stdout.on("data", (chunk: Buffer) => {
			received += chunk.toString();
		});
		child.stdout.pause();
		await new Promise((r) => setTimeout(r, 300));
		child.stdout.resume();

		const code = await closed;
		await new Promise((r) => setImmediate(r));

		expect(code).toBe(7);
		expect(received).toContain("MARKER_END_OF_OUTPUT");
		expect(received).toContain("TEST LOG:");
		expect(
			fs.readdirSync(dirPath(dir)).filter((n) => n.endsWith(".log")),
		).toHaveLength(1);
		const liveStore = fs.existsSync(dirPath(REPO_ROOT))
			? fs.readdirSync(dirPath(REPO_ROOT))
			: [];
		expect(
			liveStore.filter((n) => n.endsWith(`-${child.pid}.log`)),
		).toHaveLength(0);
	});
});

describe("the runner's own reap, on its entry (#6263)", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	function launch(args: string[], env: NodeJS.ProcessEnv = {}) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runvitest-reap-"));
		dirs.push(dir);
		const bin = path.join(dir, "fake-vitest.js");
		const started = path.join(dir, "started");
		fs.writeFileSync(
			bin,
			`#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(started)}, "");\n`,
		);
		fs.chmodSync(bin, 0o755);
		const meminfo = path.join(dir, "meminfo");
		fs.writeFileSync(meminfo, "MemAvailable: 1024 kB\n");
		const loadavg = path.join(dir, "loadavg");
		fs.writeFileSync(loadavg, "0.00 0.00 0.00 1/100 1\n");
		const config = path.join(dir, "config");
		fs.mkdirSync(config);
		const count = path.join(dir, "reaps");
		const reaper = path.join(dir, "reap.js");
		fs.writeFileSync(
			reaper,
			`require("node:fs").appendFileSync(${JSON.stringify(count)}, "x");\n`,
		);
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[path.join(__dirname, "run-vitest.js"), ...args],
			{
				env: {
					...process.env,
					...buildIsolatedEnv(dir),
					WFC_RUN_VITEST_BIN: bin,
					WFC_MEMINFO: meminfo,
					WFC_LOADAVG: loadavg,
					WFC_REAP_SCRIPT: reaper,
					CLAUDE_PROJECT_DIR: dir,
					CLAUDE_CONFIG_DIR: config,
					...env,
				},
				encoding: "utf8",
			},
		);
		return {
			reaps: fs.existsSync(count) ? fs.readFileSync(count, "utf8").length : 0,
			stderr: r.stderr,
			code: r.status,
			isStarted: fs.existsSync(started),
		};
	}

	it("reaps once before a full run launched as the bare runner", () => {
		const r = launch(WHOLE);
		expect(r.reaps).toBe(1);
		expect(r.stderr).toContain("suite reap: 1 MB available, under");
	});

	it("starts no vitest for a named run short of memory, on the gate it reads itself (#8667)", () => {
		const r = launch(["--shared", "scripts/noop.test.ts"], {
			[LANDER_RUN]: undefined,
			GITHUB_ACTIONS: undefined,
			WFC_LOAD_NO_HOLD: "1",
		});
		expect(r.stderr).toContain("joining the queue");
		expect(r.code).toBe(SUITE_NOT_RUN_EXIT);
		expect(r.isStarted).toBe(false);
	});

	it("reaps nothing where an argv refusal stops the launch", () => {
		expect(launch([...WHOLE, "--no-cache"]).reaps).toBe(0);
	});
});
