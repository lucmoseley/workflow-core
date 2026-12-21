// @vitest-environment node
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { bootProgram, launchProgram, readRunningCode } from "./refill-code.js";
import {
	dir,
	gitEnv,
	pushRealLoop,
	refillCodeFixture,
	setLoopProc,
} from "./refill-code-testkit.ts";

refillCodeFixture();

describe("control commands from a stale checkout (#4337)", () => {
	let state: string;
	let main: string;
	let pinned: string;

	const controlFile = () => path.join(state, ".refill-loop-control.json");
	const Hold = { holder: "a dispatcher", until: 8.64e15 };
	const readControl = () => JSON.parse(fs.readFileSync(controlFile(), "utf8"));

	function plant(
		install: (where: { scriptsDir: string; codeDir: string }) => string,
	) {
		({ main } = pushRealLoop());
		state = path.join(dir, "state");
		pinned = install({
			scriptsDir: path.join(main, "scripts"),
			codeDir: path.join(state, ".refill-loop-code"),
		});
		fs.appendFileSync(
			path.join(main, "scripts/lib/refill-loop.js"),
			"\n{ const real = module.exports.parseControl; module.exports.parseControl = (raw) => { const c = real(raw); if (c) delete c.launchHold; return c; }; }\n",
		);
		fs.appendFileSync(
			path.join(main, "scripts/lib/refill-commands.js"),
			"\nmodule.exports.buildStatusJson = () => ({ stale: true });\n",
		);
		fs.appendFileSync(
			path.join(main, "scripts/lib/cli-args.js"),
			"\nmodule.exports.parseOrCode = () => 2;\n",
		);
		fs.appendFileSync(
			path.join(main, "scripts/lib/refill-code.js"),
			"\nmodule.exports = {};\n",
		);
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({
				runFrom: 5,
				stopRequested: false,
				launchHold: Hold,
				seats: [],
				scope: { mode: "normal", repos: [], goal: null },
			}),
		);
	}

	const fromStale = (...argv: string[]) =>
		keptSpawn("fd").spawnSync(
			process.execPath,
			[path.join(main, "scripts", "refill-loop.js"), ...argv],
			{
				cwd: main,
				encoding: "utf8",
				env: {
					...gitEnv,
					HOME: dir,
					WFC_REFILL_DIR: state,
					CLAUDE_PROJECT_DIR: main,
					CLAUDE_CONFIG_DIR: path.join(dir, ".claude"),
					WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
				},
			},
		);

	function expectPinnedRan() {
		const status = fromStale("status", "--json");
		expect(status.status, status.stderr).toBe(0);
		expect(JSON.parse(status.stdout)).not.toHaveProperty("stale");
		const set = fromStale("set", "--pause");
		expect(set.status, set.stderr).toBe(0);
		const stop = fromStale("stop");
		expect(stop.status, stop.stderr).toBe(0);
		expect(readControl()).toMatchObject({
			launchHold: Hold,
			paused: { by: "founder" },
			stopRequested: true,
		});
		const refused = fromStale("set", "--no-such-flag");
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("usage:");
	}

	it("runs set, stop and status from the running loop's code", async () => {
		plant((where) => {
			const launch = launchProgram(where);
			if ("error" in launch) throw new Error(launch.error);
			return launch.program;
		});
		const loop = setLoopProc(
			keptSpawn("concurrent").spawn(
				process.execPath,
				[
					"-e",
					'process.stdout.write("up\\n"); setInterval(() => {}, 1000)',
					pinned,
				],
				{ stdio: ["ignore", "pipe", "ignore"] },
			),
		);
		// #5571
		await once(loop.stdout as NodeJS.ReadableStream, "data");
		fs.writeFileSync(path.join(state, ".refill-loop.pid"), String(loop.pid));
		expect(
			readRunningCode(Number(loop.pid), path.join(state, ".refill-loop-code")),
		).toEqual({ code: expect.any(String) });
		expectPinnedRan();
	});

	it("runs set, stop and status from the boot link's code where no loop runs", () => {
		plant((where) => {
			const boot = bootProgram(where);
			if ("error" in boot) throw new Error(boot.error);
			return boot.program;
		});
		expectPinnedRan();
	});
});
