// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerPath } from "./lib/dispatch-ledger.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	at,
	buildLoopEnv,
	configureCodeRoot,
	dir,
	readLines,
	refillSandbox,
	repo,
	requestStop,
	run,
	scripts,
	seat,
	settled,
	stub,
	stubDispatcher,
} from "./lib/refill-loop-run-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

refillSandbox();

describe("run (#2435)", () => {
	it("supervises a foreign checkout's launches to landing, finished or not, skipping a gone one (#3284)", async () => {
		const running = at("foreign");
		const finished = at("foreign-finished");
		for (const root of [running, finished]) {
			fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(root, ".claude", "workflow-core.json"),
				"{}\n",
			);
		}
		const buildLaunch = (
			root: string,
			n: number,
			finishedAt: number | null,
		) => ({
			root,
			issues: [n],
			prompt: `/implement ${n}`,
			seat,
			jobId: `job${n}`,
			launchedAt: Date.now(),
			finishedAt,
		});
		fs.writeFileSync(
			at(".refill-loop-state.json"),
			JSON.stringify({
				launches: [
					buildLaunch(running, 8, null),
					buildLaunch(finished, 9, Date.now()),
					buildLaunch(at("gone"), 10, Date.now()),
				],
			}),
		);
		const r = await settled(run(1), "run with foreign launches");
		expect(r.status).toBe(0);
		expect(readLines(at("supervised"))).toEqual(
			[repo, running, finished].map((d) => fs.realpathSync(d)),
		);
		expect(r.stdout).toContain(
			`landing in ${running}: exit 0\n  started the lander`,
		);
		expect(r.stdout).not.toContain(`landing in ${at("gone")}`);
	});

	it("tracks a launch a kill cut off between the dispatcher's start and the state write (#4180)", async () => {
		const file = ledgerPath(repo);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		stubDispatcher(
			`printf '{"ts":"%s","issues":[5],"prompt":"/implement 5","jobId":"job5"}\\n' "$(date -u +%FT%TZ)" >> ${shellQuote(file)}
printf '%s\\n' "$*" >> ${shellQuote(at("dispatches"))}
kill -9 $PPID\n`,
		);
		const killed = keptSpawn("signal").spawn(
			process.execPath,
			[path.join(scripts, "refill-loop.js"), "run"],
			{ cwd: dir, env: buildLoopEnv({ FAKE_SLOTS: "1" }), stdio: "ignore" },
		);
		const signal = await new Promise((done) =>
			killed.on("exit", (_, sig) => done(sig)),
		);
		const stateFile = at(".refill-loop-state.json");
		const readState = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
		expect(signal).toBe("SIGKILL");
		expect(readState().launches).toEqual([]);
		expect(readState().launching.batch).toMatchObject([
			{ prompt: "/implement 5" },
		]);

		stubDispatcher(`printf '%s\\n' "$*" >> ${shellQuote(at("dispatches"))}\n`);
		requestStop();
		const r = await settled(run(1), "run after a killed launch");

		expect(r.status).toBe(0);
		expect(readState().launches).toEqual([
			expect.objectContaining({
				prompt: "/implement 5",
				jobId: "job5",
				finishedAt: null,
			}),
		]);
		expect(readState()).not.toHaveProperty("launching");
		expect(readLines(at("dispatches"))).toEqual(["opus /implement 5"]);
		expect(readState().launchCount.count).toBe(1);
		expect(r.stdout).toMatch(
			/repo \/implement 5's launch at .* started job job5, which a kill left out of the state: tracking it/,
		);
	});

	it("tickets earlyoom's kill incidents in its own checkout each tick (#3094)", async () => {
		const code = configureCodeRoot();
		stub(
			"file-memory-kill-tickets.js",
			`require("node:fs").appendFileSync(${JSON.stringify(at("kill-filer"))}, process.cwd() + "\\n");
process.stdout.write("Memory kill incident from 2026-10-26 03:56: filed #9.");\n`,
		);
		stub("file-morning-review.js", "");
		stub("answer-review-reversals.js", "");
		const r = await settled(run(1), "run filing kill tickets");
		expect(r.status).toBe(0);
		expect(readLines(at("kill-filer"))).toEqual([fs.realpathSync(code)]);
		expect(r.stdout).toContain(
			"memory kills: exit 0\n  Memory kill incident from 2026-10-26 03:56: filed #9.",
		);
	});

	it("tickets memwatch's process runaways in its own checkout each tick (#3807)", async () => {
		const code = configureCodeRoot();
		stub("file-memory-kill-tickets.js", "");
		stub(
			"file-process-runaway-tickets.js",
			`require("node:fs").appendFileSync(${JSON.stringify(at("runaway-filer"))}, process.cwd() + "\\n");
process.stdout.write("Process runaway from 2026-10-29 19:07 UTC: filed #9.");\n`,
		);
		stub("file-morning-review.js", "");
		stub("answer-review-reversals.js", "");
		const r = await settled(run(1), "run filing runaway tickets");
		expect(r.status).toBe(0);
		expect(readLines(at("runaway-filer"))).toEqual([fs.realpathSync(code)]);
		expect(r.stdout).toContain(
			"process runaways: exit 0\n  Process runaway from 2026-10-29 19:07 UTC: filed #9.",
		);
	});
});
