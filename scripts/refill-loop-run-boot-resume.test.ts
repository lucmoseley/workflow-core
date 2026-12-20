// @vitest-environment node
// full-sweep-only: #5528
import type { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readCurrentBootId } from "./lib/arbiter-proc.js";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { exitCodeOf } from "./lib/process-fixture.ts";
import {
	at,
	buildLoopEnv,
	commandFromRepo,
	dir,
	loopControlFile,
	readLines,
	refillSandbox,
	repo,
	scripts,
	seat,
	spawnIdleHolder,
	untilLoopEnded,
} from "./lib/refill-loop-run-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import {
	type SystemctlAnswers,
	systemctlCalls,
	writeSystemctl,
} from "./lib/systemctl-fake.ts";

refillSandbox();

const emptyRepo = defineTemplate(emptyRepoTemplate);

describe("boot-resume after a restart (#3878)", () => {
	const countFrom = Date.now() - 3 * 24 * 60 * 60 * 1000;
	const writeControl = () =>
		fs.writeFileSync(
			loopControlFile(),
			JSON.stringify({
				runFrom: countFrom,
				stopRequested: false,
				seats: [seat],
				scope: { mode: "normal", repos: [repo], goal: null },
			}),
		);
	const command = commandFromRepo;
	const readLog = () => readLines(at(".refill-loop.log")).join("\n");
	const spawnHolder = () => {
		const holder = spawnIdleHolder(buildLoopEnv({}));
		fs.writeFileSync(at(".refill-loop.pid"), String(holder.pid));
		return holder;
	};
	const exited = (holder: ReturnType<typeof spawn>) => {
		const ended = exitCodeOf(holder);
		holder.kill();
		return ended;
	};

	it("restarts a loop no stop ended, however old its start, which it keeps", async () => {
		writeControl();
		expect((await command("boot-resume")).status).toBe(0);
		await untilLoopEnded();
		expect(readLines(at("dispatches"))).toEqual(["opus /implement 5"]);
		expect(JSON.parse(fs.readFileSync(loopControlFile(), "utf8")).runFrom).toBe(
			countFrom,
		);
		expect(readLog()).toContain(
			`boot resume: resumed the loop started at ${new Date(countFrom).toISOString()}, pid `,
		);
	});

	it("starts no second loop beside a running one", async () => {
		writeControl();
		const holder = spawnHolder();
		try {
			expect((await command("boot-resume")).status).toBe(0);
			expect(readLog()).toContain(
				`boot resume: not resumed: already running, pid ${holder.pid}`,
			);
			expect(
				JSON.parse(
					fs.readFileSync(at(".refill-loop-manager-restart.json"), "utf8"),
				),
			).toEqual({ bootId: readCurrentBootId(), at: expect.any(Number) });
			expect(fs.readFileSync(at(".refill-loop.pid"), "utf8")).toBe(
				String(holder.pid),
			);
			expect(fs.existsSync(at("ticks"))).toBe(false);
		} finally {
			await exited(holder);
		}
	});

	it("exits 1, logging why, where the loop's code will not launch", async () => {
		writeControl();
		emptyRepo.instantiate(at("code"));
		expect((await command("boot-resume")).status).toBe(1);
		expect(readLog()).toMatch(/boot resume: not resumed: no \S+ in /);
		expect(fs.existsSync(at("ticks"))).toBe(false);
	});

	describe("watch, the timer's look for a dead loop (#4139)", () => {
		const watch = (answers: SystemctlAnswers = {}) =>
			runInProcessAsync(path.join(scripts, "refill-loop.js"), ["watch"], {
				cwd: dir,
				env: buildLoopEnv({
					WFC_SYSTEMCTL: writeSystemctl(at("watch-bin"), answers),
				}),
			});
		const readCalls = () => systemctlCalls(at("watch-bin"));

		it("restarts the boot unit past a dead loop's pidfile, so boot-resume decides", async () => {
			writeControl();
			const holder = spawnHolder();
			await exited(holder);
			expect((await watch()).status).toBe(0);
			expect(readCalls()).toEqual([
				"systemctl --user restart refill-loop-boot.service",
			]);
			expect(fs.existsSync(at("ticks"))).toBe(false);
		});

		it("stands down while a launch is in flight, its lock live", async () => {
			writeControl();
			const launcher = spawnIdleHolder(buildLoopEnv({}));
			fs.writeFileSync(at(".refill-loop-launch.pid"), String(launcher.pid));
			try {
				expect((await watch()).status).toBe(0);
				expect(readCalls()).toEqual([]);
			} finally {
				await exited(launcher);
			}
		});

		it("exits 1, naming the restart, where it fails, for the unit's ExecStopPost", async () => {
			writeControl();
			const r = await watch({
				fails: { restart: { exit: 1, says: "denied" } },
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("--user restart refill-loop-boot.service");
			expect(r.stderr).toContain("denied");
		});
	});

	describe("where the spawned loop holds no lock (#4083)", () => {
		const commandWithPreload = (source: string, ...argv: string[]) => {
			const preload = at("preload.js");
			fs.writeFileSync(
				preload,
				`if (process.argv[2] === "run") { ${source} }\n`,
			);
			return runInProcessAsync(path.join(scripts, "refill-loop.js"), argv, {
				cwd: dir,
				env: buildLoopEnv({
					FAKE_SLOTS: "1",
					CLAUDE_PROJECT_DIR: repo,
					NODE_OPTIONS: `--require ${preload}`,
				}),
			});
		};
		const Dies = "process.exit(0);";
		const buildLosingPreload = () => `
			const holder = require("node:child_process").spawn(
				process.execPath,
				["-e", "setInterval(() => {}, 1000)", "refill-loop.js"],
				{ detached: true, stdio: "ignore" },
			);
			holder.unref();
			require("node:fs").writeFileSync(${JSON.stringify(at(".refill-loop.pid"))}, String(holder.pid));
		`;

		it("boot-resume exits 1, logging a failure, where the loop dies", async () => {
			writeControl();
			const r = await commandWithPreload(Dies, "boot-resume");
			expect(r.status).toBe(1);
			expect(readLog()).toContain(
				"boot resume: not resumed: the loop exited without holding",
			);
			expect(readLog()).not.toContain("resumed the loop");
		});

		it("boot-resume names the holder where the loop loses the lock", async () => {
			writeControl();
			const r = await commandWithPreload(buildLosingPreload(), "boot-resume");
			const holder = Number(fs.readFileSync(at(".refill-loop.pid"), "utf8"));
			try {
				expect(r.status).toBe(1);
				expect(readLog()).toContain(
					`boot resume: not resumed: pid ${holder} holds`,
				);
				expect(readLog()).toContain("another refill loop holds");
				expect(readLog()).not.toContain("resumed the loop");
			} finally {
				process.kill(holder, "SIGKILL");
			}
		});

		it("`start` reports no started loop where the loop dies", async () => {
			writeControl();
			const r = await commandWithPreload(Dies, "start");
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"refill loop not started: the loop exited without holding",
			);
			expect(r.stderr).toContain(`log: ${at(".refill-loop.log")}`);
			expect(readLog()).toContain(
				"refill loop not started: the loop exited without holding",
			);
			expect(r.stdout).not.toContain("refill loop started");
		});
	});
});
