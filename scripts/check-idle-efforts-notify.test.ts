// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildStartEnv,
	writeJobRecord,
} from "./lib/background-start-testkit.ts";
import {
	buildCheckout,
	buildNode,
	DAMAGE,
	DAMAGE_SUMMARY,
	DAY,
	dir,
	home,
	NOW,
	run,
	STOP_LINE,
	serveCore,
	tearHoldStore,
	withLiveLoop,
} from "./lib/check-idle-efforts-testkit.ts";
import { readStamp, recordDelivery } from "./lib/delivery-stamp.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { base as notifyBase, readReport } from "./lib/notify-report.js";
import { present } from "./lib/present-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("at session start (--notify, #3644)", () => {
	const oneIdle = { "o/core": [buildNode(3)] };
	const stampPath = () => path.join(notifyBase(), "idle-efforts.notified");
	const stubStart = (jobDir?: string) => {
		for (const [k, v] of Object.entries(buildStartEnv(jobDir)))
			vi.stubEnv(k, v);
	};

	beforeEach(() => {
		const config = path.join(dir, "config");
		const second = path.join(dir, "second");
		vi.stubEnv("CLAUDE_CONFIG_DIR", config);
		vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
		vi.stubEnv("WFC_CLAUDE_CONFIG_A", config);
		vi.stubEnv("WFC_CLAUDE_CONFIG_B", second);
		vi.stubEnv("WFC_CLAUDE_CONFIG_C", second);
		vi.stubEnv("WFC_NOTIFY_PERSIST", "");
		stubStart();
		buildCheckout("core", "o/core");
	});

	it("names a finding once a day, and again the next day, with the loop stopped", async () => {
		const first = await run(oneIdle, ["--notify"]);
		expect(first.stdout).toContain(STOP_LINE);
		expect(first.stdout).toContain("o/core: 1 idle past 2 days");

		const again = await run(oneIdle, ["--notify"]);
		expect(again.stdout).toBe("");

		const seen = JSON.parse(fs.readFileSync(stampPath(), "utf8"));
		fs.writeFileSync(
			stampPath(),
			JSON.stringify({ ...seen, day: "2000-01-01" }),
		);
		const nextDay = await run(oneIdle, ["--notify"]);
		expect(nextDay.stdout).toContain("o/core: 1 idle past 2 days");
	});

	it.each(DAMAGE)(
		"prints the line for damaged %s once a day (#3918)",
		async (_, damage, says) => {
			const refill = serveCore();
			damage(refill);
			await withLiveLoop(refill, async () => {
				const first = await run({ "o/core": [] }, ["--notify"]);
				expect(first.stdout).toContain("Refill loop file damaged: ");
				for (const text of says) expect(first.stdout).toContain(text);
				expect(first.stdout).toContain(DAMAGE_SUMMARY);

				const again = await run({ "o/core": [] }, ["--notify"]);
				expect(again.stdout).toBe("");
			});
		},
	);

	it("names a tracker again the same day once it holds a new finding", async () => {
		await run(oneIdle, ["--notify"]);
		const r = await run({ "o/core": [buildNode(3), buildNode(4)] }, [
			"--notify",
		]);
		expect(r.stdout).toContain("o/core: 2 idle past 2 days");
	});

	describe("a stopped loop with no unseen idle row (#3892)", () => {
		const nothingIdle = { "o/core": [] };
		const refillDir = () => {
			const refill = path.join(dir, "refill");
			fs.mkdirSync(refill, { recursive: true });
			return refill;
		};

		it("names and stamps it, then nothing that day, then again the next day", async () => {
			const first = await run(nothingIdle, ["--notify"]);
			expect(first.stdout).toContain(STOP_LINE);
			expect(first.stdout).toContain("WARN: 1 finding(s)");
			expect(fs.existsSync(stampPath())).toBe(true);

			expect((await run(nothingIdle, ["--notify"])).stdout).toBe("");

			const { seen } = JSON.parse(present(readStamp("idle-efforts")));
			recordDelivery(
				"idle-efforts",
				JSON.stringify({ day: "2000-01-01", seen }),
			);
			expect((await run(nothingIdle, ["--notify"])).stdout).toContain(
				STOP_LINE,
			);
		});

		it("names it once the day's rows have been shown, and only once", async () => {
			await withLiveLoop(refillDir(), async () => {
				await run(oneIdle, ["--notify"]);
			});
			const stopped = await run(oneIdle, ["--notify"]);
			expect(stopped.stdout).toContain(STOP_LINE);
			expect(stopped.stdout).not.toContain("o/core: 1 idle");
			expect((await run(oneIdle, ["--notify"])).stdout).toBe("");
		});

		it("names a loop that died with no stop written: dead pid, running state", async () => {
			const refill = refillDir();
			const dead = keptSpawn("boundary").spawnSync(process.execPath, [
				"-e",
				"",
			]);
			fs.writeFileSync(path.join(refill, ".refill-loop.pid"), String(dead.pid));
			fs.writeFileSync(
				path.join(refill, ".refill-loop-state.json"),
				JSON.stringify({ launches: [], held: [] }),
			);
			expect((await run(nothingIdle, ["--notify"])).stdout).toContain(
				STOP_LINE,
			);
		});

		it("names a later run's stop the same day, its control's start having moved", async () => {
			const refill = refillDir();
			const control = (from: number) =>
				fs.writeFileSync(
					path.join(refill, ".refill-loop-control.json"),
					JSON.stringify({
						scope: { mode: "normal", repos: [] },
						runFrom: from,
					}),
				);
			control(NOW - DAY);
			await run(nothingIdle, ["--notify"]);
			expect((await run(nothingIdle, ["--notify"])).stdout).toBe("");
			control(NOW);
			expect((await run(nothingIdle, ["--notify"])).stdout).toContain(
				STOP_LINE,
			);
		});

		it("leaves a stopped loop's damaged control to check-refill-loop-stop.js, keying its stop on the last tick's run (#3927)", async () => {
			const refill = refillDir();
			fs.writeFileSync(path.join(refill, ".refill-loop-control.json"), "{");
			const tickAt = (from: number) =>
				fs.writeFileSync(
					path.join(refill, ".refill-loop-state.json"),
					JSON.stringify({ launchCount: { from, count: 0 } }),
				);
			tickAt(NOW - DAY);
			const first = await run(nothingIdle, ["--notify"]);
			expect(first.stdout).toContain(STOP_LINE);
			expect(first.stdout).not.toContain("Refill loop file damaged");
			expect((await run(nothingIdle, ["--notify"])).stdout).toBe("");
			tickAt(NOW);
			expect((await run(nothingIdle, ["--notify"])).stdout).toContain(
				STOP_LINE,
			);
		});

		it("prints nothing for a live loop", async () => {
			await withLiveLoop(refillDir(), async () => {
				const r = await run(nothingIdle, ["--notify"]);
				expect(r.stdout).toBe("");
				expect(fs.existsSync(stampPath())).toBe(false);
			});
		});

		it("names it at a background job's start but stamps nothing, leaving it for the founder's", async () => {
			stubStart(path.join(dir, "job"));
			expect((await run(nothingIdle, ["--notify"])).stdout).toContain(
				STOP_LINE,
			);
			expect(fs.existsSync(stampPath())).toBe(false);

			stubStart();
			expect((await run(nothingIdle, ["--notify"])).stdout).toContain(
				STOP_LINE,
			);
			expect(fs.existsSync(stampPath())).toBe(true);
		});

		it("neither prints nor stamps on a compaction", async () => {
			const r = await run(nothingIdle, ["--notify"], "compact");
			expect(r.stdout).toBe("");
			expect(fs.existsSync(stampPath())).toBe(false);
		});

		it("prints it again through the real reader the next day, its text unchanged", async () => {
			vi.stubEnv("WFC_NOTIFY_PERSIST", "1");
			const replay = () => {
				const r = runInProcess(
					path.join(__dirname, "replay-notify-reports.js"),
					["--notify"],
					{
						cwd: dir,
						env: { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: dir },
						stdin: JSON.stringify({
							hook_event_name: "SessionStart",
							source: "startup",
						}),
					},
				);
				expect(r.status).toBe(0);
				return r.stdout;
			};
			await run(nothingIdle, ["--notify"]);
			expect(replay()).toContain(STOP_LINE);
			await run(nothingIdle, ["--notify"]);
			expect(replay()).not.toContain(STOP_LINE);

			const { seen } = JSON.parse(present(readStamp("idle-efforts")));
			recordDelivery(
				"idle-efforts",
				JSON.stringify({ day: "2000-01-01", seen }),
			);
			await run(nothingIdle, ["--notify"]);
			expect(replay()).toContain(STOP_LINE);
		});

		it("reaches the persisted report for the reader to stamp", async () => {
			vi.stubEnv("WFC_NOTIFY_PERSIST", "1");
			await run(nothingIdle, ["--notify"]);
			const shown = present(readReport("idle-efforts"));
			expect(shown.outcome).toBe("WARN");
			expect(shown.text).toContain(STOP_LINE);
			recordDelivery("idle-efforts", present(shown.stamp));
			await run(nothingIdle, ["--notify"]);
			expect(present(readReport("idle-efforts")).text).toBe("");
		});
	});

	it("neither reads, prints nor stamps on a compaction", async () => {
		const r = await run(oneIdle, ["--notify"], "compact");
		expect(r.stdout).toBe("");
		expect(r.calls).toEqual([]);
		expect(fs.existsSync(stampPath())).toBe(false);
		expect((await run(oneIdle, ["--notify"])).stdout).toContain(
			"o/core: 1 idle",
		);
	});

	it("names every finding on a plain run, and stamps nothing", async () => {
		await run(oneIdle, ["--notify"]);
		const r = await run(oneIdle);
		expect(r.out).toContain("o/core: 1 idle past 2 days");
		fs.rmSync(stampPath());
		await run(oneIdle);
		expect(fs.existsSync(stampPath())).toBe(false);
	});

	it("names an unseen finding at a background job's start but stamps nothing, leaving it for the founder's start (#3725)", async () => {
		stubStart(path.join(dir, "job"));
		const job = await run(oneIdle, ["--notify"]);
		expect(job.stdout).toContain("o/core: 1 idle past 2 days");
		expect(fs.existsSync(stampPath())).toBe(false);

		stubStart();
		expect((await run(oneIdle, ["--notify"])).stdout).toContain(
			"o/core: 1 idle past 2 days",
		);
		expect(fs.existsSync(stampPath())).toBe(true);
	});

	it("names and stamps a finding at a job he launched from the agents view (#3772)", async () => {
		const job = writeJobRecord(path.join(dir, "his"), "claude");
		stubStart(job);
		const { stdout } = await run(oneIdle, ["--notify"]);
		stubStart();
		expect(stdout).toContain("o/core: 1 idle past 2 days");
		expect(fs.existsSync(stampPath())).toBe(true);
	});

	it("stamps nothing at a resume of his own job, which the loop may have woken, and stamps at its start (#3841)", async () => {
		stubStart(writeJobRecord(path.join(dir, "his"), "claude"));
		const resume = await run(oneIdle, ["--notify"], "resume");
		expect(resume.stdout).toContain("o/core: 1 idle past 2 days");
		expect(fs.existsSync(stampPath())).toBe(false);

		const start = await run(oneIdle, ["--notify"], "startup");
		expect(start.stdout).toContain("o/core: 1 idle past 2 days");
		expect(fs.existsSync(stampPath())).toBe(true);
	});

	describe("under persist mode", () => {
		beforeEach(() => {
			vi.stubEnv("WFC_NOTIFY_PERSIST", "1");
		});

		it("carries the signature for the reader, and reports again until the reader stamps it", async () => {
			await run(oneIdle, ["--notify"]);
			expect(fs.existsSync(stampPath())).toBe(false);
			const first = present(readReport("idle-efforts"));
			expect(first.text).toContain("o/core: 1 idle past 2 days");

			expect(first.maxAgeMs).toBe(7 * 24 * 60 * 60 * 1000);

			await run(oneIdle, ["--notify"]);
			const unshown = present(readReport("idle-efforts"));
			expect(unshown.text).toContain("o/core: 1 idle past 2 days");

			recordDelivery("idle-efforts", present(unshown.stamp));
			await run(oneIdle, ["--notify"]);
			expect(present(readReport("idle-efforts")).text).toBe("");
		});

		it("carries a damaged file's line for the reader, and names it again until the reader stamps it (#3918)", async () => {
			const refill = serveCore();
			tearHoldStore(refill);
			await withLiveLoop(refill, async () => {
				await run({ "o/core": [] }, ["--notify"]);
				const first = present(readReport("idle-efforts"));
				expect(first.text).toContain("Refill loop file damaged: ");

				await run({ "o/core": [] }, ["--notify"]);
				const unshown = present(readReport("idle-efforts"));
				expect(unshown.text).toContain("Refill loop file damaged: ");

				recordDelivery("idle-efforts", present(unshown.stamp));
				await run({ "o/core": [] }, ["--notify"]);
				expect(present(readReport("idle-efforts")).text).toBe("");
			});
		});

		it("leaves a report not yet shown in place on a compaction", async () => {
			await run(oneIdle, ["--notify"]);
			await run(oneIdle, ["--notify"], "compact");
			expect(present(readReport("idle-efforts")).text).toContain(
				"o/core: 1 idle past 2 days",
			);
		});
	});
});
