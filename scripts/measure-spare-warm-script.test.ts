// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildRunEnv,
	buildSpawnLine,
	logA,
	SCRIPT,
	stat,
	statm,
	watch,
} from "./lib/measure-spare-warm-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

describe("the script itself (mantahostels#2588)", () => {
	it("refuses --watch and --probe together, and refuses neither, each with usage on stderr", async () => {
		fs.writeFileSync(logA(), "");
		const both = await runInProcessAsync(SCRIPT, ["--watch", "--probe"], {
			env: buildRunEnv(),
		});
		expect(both.status).toBe(2);
		expect(both.stderr).toContain("usage:");
		const neither = await runInProcessAsync(SCRIPT, [], { env: buildRunEnv() });
		expect(neither.status).toBe(2);
		expect(neither.stderr).toContain("usage:");
	});

	it("refuses a --timeout-seconds that is not a positive number", async () => {
		fs.writeFileSync(logA(), "");
		for (const bad of ["soon", "0", "-5"]) {
			const r = await runInProcessAsync(
				SCRIPT,
				["--watch", "--timeout-seconds", bad],
				{ env: buildRunEnv() },
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("--timeout-seconds must be a positive number");
		}
	});

	it("refuses a --prompt with no value before any probe launches", async () => {
		fs.writeFileSync(logA(), "");
		const r = await runInProcessAsync(SCRIPT, ["--probe", "--prompt"], {
			env: buildRunEnv(),
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/^--prompt needs a value\n/);
	});

	it("refuses a machine with no daemon.log at all, rather than waiting out the timeout", async () => {
		const r = await runInProcessAsync(
			SCRIPT,
			["--watch", "--timeout-seconds", "600"],
			{ env: buildRunEnv() },
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no daemon.log");
	});

	it("exits 1 and says so where no spare was spawned in the window", async () => {
		fs.writeFileSync(logA(), "");
		const r = await runInProcessAsync(
			SCRIPT,
			["--watch", "--timeout-seconds", "1"],
			{ env: buildRunEnv() },
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("no spare was spawned");
	});

	it("reports the pair's plateau, and names the pid as the pty-host's", async () => {
		fs.writeFileSync(logA(), "");
		statm(2000, 80);
		statm(2001, 320);
		stat(2001, 2000);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(2000)), 200);
		const r = await runInProcessAsync(
			SCRIPT,
			["--watch", "--timeout-seconds", "20"],
			{ env: buildRunEnv() },
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("pty-host pid       2000");
		expect(r.stdout).toContain("plateau RSS        400 MB (the pair)");
		expect(r.stdout).toContain("WFC_DISPATCH_STAGGER_SECONDS");
	});

	it("emits the same reading as JSON under --json", async () => {
		fs.writeFileSync(logA(), "");
		statm(2100, 80);
		statm(2101, 320);
		stat(2101, 2100);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(2100)), 200);
		const r = await watch(20);
		expect(r.status).toBe(0);
		expect(r.reading.pid).toBe(2100);
		expect(r.reading.mode).toBe("watch");
		expect(r.reading.verdict).toBe("plateau");
		expect(r.reading.plateauMb).toBe(400);
		expect(r.reading.probeBin).toBeNull();
	});
});
