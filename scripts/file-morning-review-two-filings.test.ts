// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildRunEnv,
	readCreated,
	refillFile,
	run,
	SCRIPT,
	seed,
	stub,
	TODAY,
	wfc,
} from "./lib/file-morning-review-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const lockFile = () => refillFile(".morning-review-filing.pid");
// #3813 guess: two filings at some 10 s each on a loaded machine
const TWO_FILINGS_TIMEOUT_MS = 120_000;

describe("file-morning-review.js (#2011)", () => {
	describe("two filings at once (#3813)", () => {
		const reviewCreates = () =>
			fs
				.readFileSync(stub("calls.log"), "utf8")
				.split("\n")
				.filter(
					(l) => l.startsWith("issue create") && l.includes("Morning review"),
				);

		it(
			"leaves one issue for the day when both really run",
			async () => {
				seed([]);
				const filing = () =>
					new Promise<{ status: number | null; stderr: string }>(
						(resolve, reject) => {
							const child = keptSpawn("concurrent").spawn(
								process.execPath,
								[SCRIPT],
								{
									cwd: wfc(),
									env: { ...buildRunEnv(), CLAUDE_PROJECT_DIR: wfc() },
									stdio: ["ignore", "ignore", "pipe"],
								},
							);
							let stderr = "";
							child.stderr.on("data", (d) => {
								stderr += d;
							});
							child.on("error", reject);
							child.on("close", (status) => resolve({ status, stderr }));
						},
					);
				const runs = await Promise.all([filing(), filing()]);
				expect(reviewCreates()).toHaveLength(1);
				expect(fs.existsSync(lockFile())).toBe(false);
				expect(runs.some((r) => r.status === 0)).toBe(true);
				for (const r of runs.filter((f) => f.status !== 0)) {
					expect(r.status).toBe(1);
					expect(r.stderr).toContain("another run is filing today's review");
				}
			},
			TWO_FILINGS_TIMEOUT_MS,
		);

		it("files nothing and exits 1 while another filing holds the lock, so the loop's next tick retries", async () => {
			seed([]);
			fs.mkdirSync(path.dirname(lockFile()), { recursive: true });
			const holder = keptSpawn("concurrent").spawn(
				process.execPath,
				["-e", "setInterval(() => {}, 1000)", path.basename(SCRIPT)],
				{ stdio: "ignore" },
			);
			try {
				fs.writeFileSync(lockFile(), String(holder.pid));
				const r = await run();
				expect(r.status).toBe(1);
				expect(r.stderr).toContain(
					`another run is filing today's review (pid ${holder.pid}). Nothing filed: re-run once it ends.`,
				);
				expect(readCreated()).toHaveLength(0);

				const dry = await run(["--dry-run"]);
				expect(dry.status).toBe(0);
				expect(dry.stdout).toContain(`${TODAY}\n\n## Question`);
			} finally {
				holder.kill();
			}
		});
	});
});
