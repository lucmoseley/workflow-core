// @vitest-environment node

import { spawn as realSpawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isDead } from "./lib/process-fixture.ts";
import {
	isolateEach,
	REAL_CHILD_TIMEOUT_MS,
	repo,
	WHOLE,
} from "./lib/run-vitest-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { sweepAtStart } from "./lib/suite-ceiling.js";
import { main } from "./run-vitest.js";

isolateEach();

// guess: far past a worker's start or death on a loaded machine, #7389
const WAIT = { timeout: 10_000, interval: 50 };

describe("a reparented worker with no user scope", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	function standIn(root: string) {
		const bin = path.join(root, "fake-vitest.sh");
		fs.writeFileSync(
			bin,
			[
				"#!/bin/sh",
				`setsid sleep 300 </dev/null >/dev/null 2>&1 & echo $! > ${shellQuote(`${root}/worker.tmp`)}`,
				`echo $$ > ${shellQuote(`${root}/child`)}`,
				`mv ${shellQuote(`${root}/worker.tmp`)} ${shellQuote(`${root}/worker`)}`,
				"exec sleep 300",
				"",
			].join("\n"),
		);
		fs.chmodSync(bin, 0o755);
		return bin;
	}

	const pidIn = (root: string, name: string) =>
		Number(fs.readFileSync(path.join(root, name), "utf8"));

	async function expectDies(pid: number) {
		try {
			await vi.waitFor(() => expect(isDead(pid)).toBe(true), WAIT);
		} finally {
			if (!isDead(pid)) process.kill(pid, "SIGKILL");
		}
	}

	it("kills it after a stall kill", async () => {
		const root = repo();
		const bin = standIn(root);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		let code: number;
		try {
			code = await main(WHOLE, {
				root,
				bin,
				spawnFn: realSpawn,
				stall: 1000,
				expand: () => null,
				inflightFile: path.join(root, "run.inflight.json"),
			});
		} finally {
			stderr.mockRestore();
			stdout.mockRestore();
		}
		expect(code).toBe(1);
		expect(isDead(pidIn(root, "child"))).toBe(true);
		await expectDies(pidIn(root, "worker"));
	});

	function wrapperTmp(root: string) {
		const at = path.join(root, "wrapper-tmp");
		fs.mkdirSync(at, { recursive: true });
		return at;
	}

	async function launchWrapper(root: string, killCarrierSource = "") {
		const wrapper = realSpawn(
			process.execPath,
			[
				"-e",
				`require(${JSON.stringify(path.resolve("scripts/run-vitest.js"))}).main(
					${JSON.stringify(WHOLE)},
					{
						root: ${JSON.stringify(root)},
						bin: ${JSON.stringify(standIn(root))},
						spawnFn: require("node:child_process").spawn,
						stall: 0,
						expand: () => null,
						out: { write: () => true },
						err: { write: () => true },
						inflightFile: ${JSON.stringify(path.join(root, "run.inflight.json"))},
						${killCarrierSource && `killCarrier: ${killCarrierSource},`}
					},
				);`,
			],
			{
				stdio: ["ignore", "ignore", "pipe"],
				env: { ...process.env, TMPDIR: wrapperTmp(root) },
			},
		);
		let stderr = "";
		wrapper.stderr?.on("data", (chunk) => {
			stderr += String(chunk);
		});
		const ready = path.join(root, "worker");
		try {
			await vi.waitFor(() => expect(fs.existsSync(ready)).toBe(true), WAIT);
		} catch (e) {
			wrapper.kill("SIGKILL");
			throw e;
		}
		return {
			stderr: () => stderr,
			kill: (signal: NodeJS.Signals) =>
				new Promise<void>((resolve) => {
					wrapper.on("close", () => resolve());
					wrapper.kill(signal);
				}),
		};
	}

	it("kills it when the wrapper is SIGTERMed", async () => {
		const root = repo();
		await (await launchWrapper(root)).kill("SIGTERM");
		await expectDies(pidIn(root, "worker"));
		expect(
			fs
				.readdirSync(wrapperTmp(root))
				.filter((n) => n.startsWith("wfc-vitest-")),
		).toEqual([]);
	});

	it("names a carrier kill that fails on a SIGTERM (#3528)", async () => {
		const root = repo();
		const wrapper = await launchWrapper(
			root,
			`() => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); }`,
		);
		await wrapper.kill("SIGTERM");
		const worker = pidIn(root, "worker");
		const child = pidIn(root, "child");
		for (const pid of [worker, child])
			if (!isDead(pid)) process.kill(pid, "SIGKILL");
		expect(wrapper.stderr()).toMatch(
			/a process of this run could not be killed \(EPERM\)/,
		);
	});

	it("leaves it to the next run's sweep when the wrapper is SIGKILLed (#3528)", async () => {
		const root = repo();
		await (await launchWrapper(root)).kill("SIGKILL");
		const ours = new Set([pidIn(root, "worker"), pidIn(root, "child")]);
		let said = "";
		sweepAtStart({
			err: {
				write: (s: string) => {
					said += s;
				},
			},
			kill: (pid: number, signal: NodeJS.Signals) => {
				if (!ours.has(pid))
					throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
				process.kill(pid, signal);
			},
		});
		expect(said).not.toMatch(/could not be killed/);
		await expectDies(pidIn(root, "worker"));
	});
});
