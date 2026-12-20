// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	at,
	buildLoopEnv,
	configureCodeRoot,
	dir,
	polled,
	readLines,
	refillSandbox,
	run,
	SETTLE_MS,
	scripts,
	settled,
	stub,
} from "./lib/refill-loop-run-testkit.ts";
import { WAIT_POLL_MS } from "./lib/wait-for.ts";

refillSandbox();

describe("run (#2435)", () => {
	describe("the morning review child a tick runs (#3405)", () => {
		const zoneAt = (hour: number) => {
			const offset = ((hour - new Date().getUTCHours() + 36) % 24) - 12;
			return {
				zone: `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`,
				today: new Date(Date.now() + offset * 3600 * 1000)
					.toISOString()
					.slice(0, 10),
			};
		};

		const restart = () => {
			const file = at(".refill-loop-control.json");
			fs.writeFileSync(
				file,
				JSON.stringify({
					...JSON.parse(fs.readFileSync(file, "utf8")),
					stopRequested: false,
				}),
			);
		};

		const resultFile = () => at(".refill-review-result.json");

		const appeared = (file: string) =>
			polled(() => fs.existsSync(file), `${file} to appear`);

		const buildReviewRecorder = (name: string) =>
			`const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(at("reviews"))}, ${JSON.stringify(`${name}\n`)});`;

		const stubHeldFiling = () => {
			configureCodeRoot();
			fs.copyFileSync(
				path.join(__dirname, "refill-review-run.js"),
				path.join(scripts, "refill-review-run.js"),
			);
			const release = JSON.stringify(at("release"));
			stub(
				"file-morning-review.js",
				`${buildReviewRecorder("file-morning-review.js")}
while (!fs.existsSync(${release})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${WAIT_POLL_MS});
process.stdout.write("filed #900");\n`,
			);
		};

		it("launches and writes its concurrency row on every tick while the filing runs detached, then logs it and records today (#3765)", async () => {
			const { zone, today } = zoneAt(12);
			stubHeldFiling();
			stub("file-memory-kill-tickets.js", "");
			stub(
				"answer-review-reversals.js",
				buildReviewRecorder("answer-review-reversals.js"),
			);
			fs.writeFileSync(
				at(".refill-loop-state.json"),
				JSON.stringify({ launches: [], reviewRunOn: null }),
			);
			const tick = async () => {
				restart();
				const r = await settled(run(1, { TZ: zone }), "run reviewing");
				expect(r.status).toBe(0);
				return r;
			};
			const readReviewRunOn = () =>
				JSON.parse(fs.readFileSync(at(".refill-loop-state.json"), "utf8"))
					.reviewRunOn;

			await tick();
			await appeared(at("reviews"));
			const second = await tick();
			expect(readLines(at("dispatches"))).toHaveLength(2);
			expect(readLines(at("reviews"))).toEqual(["file-morning-review.js"]);
			expect(second.stdout).not.toContain("morning review:");
			expect(readReviewRunOn()).toBeNull();
			expect(readLines(at("concurrency.jsonl"))).toHaveLength(2);

			fs.writeFileSync(at("release"), "");
			await appeared(resultFile());
			const third = await tick();
			expect(third.stdout).toContain("morning review: exit 0\n  filed #900");
			expect(readReviewRunOn()).toBe(today);
			expect(readLines(at("dispatches"))).toHaveLength(3);
			await appeared(resultFile());
			expect(readLines(at("reviews"))).toEqual([
				"file-morning-review.js",
				"answer-review-reversals.js",
			]);
		});

		it("a second runner exits at once while the first holds the pidfile, writing no result (#3814)", async () => {
			stubHeldFiling();
			const runner = path.join(scripts, "refill-review-run.js");
			const env = buildLoopEnv({ CLAUDE_PROJECT_DIR: dir });
			const start = JSON.stringify({
				due: true,
				script: "file-morning-review.js",
				label: "morning review",
				today: "2026-11-02",
			});
			const first = keptSpawn("concurrent").spawn(
				process.execPath,
				[runner, start],
				{
					env,
					detached: true,
					stdio: "ignore",
				},
			);
			first.unref();
			await appeared(at("reviews"));

			const second = keptSpawn("concurrent").spawnSync(
				process.execPath,
				[runner, start],
				{
					encoding: "utf8",
					env,
					timeout: SETTLE_MS,
				},
			);
			expect(second.status).toBe(0);
			expect(second.stdout + second.stderr).toBe("");
			expect(readLines(at("reviews"))).toEqual(["file-morning-review.js"]);
			expect(fs.existsSync(resultFile())).toBe(false);

			fs.writeFileSync(at("release"), "");
			await appeared(resultFile());
		});
	});
});
