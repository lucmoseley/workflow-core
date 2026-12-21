// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildRunEnv,
	buildSpawnLine,
	dir,
	logA,
	SCRIPT,
	watch,
} from "./lib/measure-spare-warm-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

describe("the daemon-log spawn line (mantahostels#2588)", () => {
	it("reads the pid and the timestamp off a real line", async () => {
		fs.writeFileSync(logA(), "");
		setTimeout(
			() =>
				fs.appendFileSync(
					logA(),
					"[2026-09-02T09:33:04.883Z] [bg] bg spare spawned host pid=2699405\n",
				),
			200,
		);
		const { reading } = await watch(4);
		expect(reading.pid).toBe(2_699_405);
		expect(reading.spawnedAt).toBe("2026-09-02T09:33:04.883Z");
	});

	for (const [what, line] of [
		[
			"the claim line that precedes it",
			"[2026-09-02T09:33:04.871Z] [bg] bg claimed-spare 02fff7fe (shell)\n",
		],
		[
			"a settled line",
			"[2026-09-02T09:34:15.621Z] [bg] bg settled 6985b38d (killed)\n",
		],
	]) {
		it(`does not match ${what}`, async () => {
			fs.writeFileSync(logA(), "");
			setTimeout(() => fs.appendFileSync(logA(), line), 100);
			const r = await watch(0.6);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("no spare was spawned");
		});
	}
});

describe("finding the next spawn (mantahostels#2588)", () => {
	it("ignores what the log already held and reports only a new line", async () => {
		fs.writeFileSync(
			logA(),
			"[2026-09-02T08:00:00.000Z] [bg] bg spare spawned host pid=111\n",
		);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(222)), 200);
		expect((await watch(4)).reading.pid).toBe(222);
	});

	it("watches every config dir, not only the first", async () => {
		fs.writeFileSync(logA(), "");
		const other = path.join(dir, "b", "daemon.log");
		fs.writeFileSync(other, "");
		setTimeout(() => fs.appendFileSync(other, buildSpawnLine(333)), 200);
		const { reading } = await watch(4);
		expect(reading.pid).toBe(333);
		expect(reading.log).toBe(other);
	});

	it("re-baselines a truncated log instead of throwing", async () => {
		fs.writeFileSync(logA(), "x".repeat(5000));
		setTimeout(() => fs.writeFileSync(logA(), ""), 150);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(444)), 500);
		expect((await watch(4)).reading.pid).toBe(444);
	});
});

describe("a spawn line split across two reads (mantahostels#2588)", () => {
	it("carries the unterminated half forward and matches the joined line", async () => {
		fs.writeFileSync(logA(), "");
		setTimeout(
			() =>
				fs.appendFileSync(
					logA(),
					"[2026-09-02T09:00:00.000Z] [bg] bg spare spa",
				),
			200,
		);
		setTimeout(() => fs.appendFileSync(logA(), "wned host pid=555\n"), 700);
		expect((await watch(6)).reading.pid).toBe(555);
	});

	it("says a log went rather than skipping it in silence for the rest of the run", async () => {
		const log = logA();
		fs.writeFileSync(log, "");
		const r = await runInProcessAsync(
			SCRIPT,
			["--watch", "--timeout-seconds", "1"],
			{ env: buildRunEnv() },
		);
		expect(r.status).toBe(1);
		fs.rmSync(log);
		const r2 = await runInProcessAsync(
			SCRIPT,
			["--watch", "--timeout-seconds", "1"],
			{ env: buildRunEnv() },
		);
		expect(r2.status).toBe(2);
		expect(r2.stderr).toContain("no daemon.log");
	});
});
