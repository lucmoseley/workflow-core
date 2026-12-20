// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	at,
	buildLoopEnv,
	dir,
	polled,
	readLines,
	refillSandbox,
	repo,
	requestStop,
	run,
	runAsProcess,
	runTicks,
	scripts,
	seat,
	settled,
	spawnIdleHolder,
	stub,
} from "./lib/refill-loop-run-testkit.ts";
import { buildShortlist, buildShortlistStub } from "./lib/shortlist-fake.ts";

refillSandbox();

describe("the loop's goal across ticks (#3864)", () => {
	const writeScope = (scope: object) =>
		fs.writeFileSync(
			at(".refill-loop-control.json"),
			JSON.stringify({
				runFrom: Date.now(),
				stopRequested: false,
				seats: [seat],
				scope,
			}),
		);
	const stubRecordingShortlist = () =>
		stub(
			"pick-next.js",
			`require("node:fs").appendFileSync(${JSON.stringify(at("picks"))}, process.argv.slice(2).join(" ") + "\\n");
${buildShortlistStub(buildShortlist())}`,
		);
	it("reads the frontier bare once the goal is cleared, the loop running on", async () => {
		stubRecordingShortlist();
		writeScope({
			mode: "normal",
			repos: [repo],
			goal: {
				form: "issues",
				text: "7",
				refs: [{ repo: path.basename(repo), number: 7 }],
				setAt: 3,
			},
		});
		const running = runTicks(2, 1);
		await polled(
			() => readLines(at("picks")).length > 0,
			"a tick reading the frontier",
		);
		writeScope({ mode: "normal", repos: [repo], goal: null });
		fs.appendFileSync(at(".refill-loop-wake"), `${Date.now()}\n`);
		await polled(
			() => readLines(at("picks")).at(-1) === "--json",
			"a tick reading the frontier bare",
		);
		expect((await settled(running, "run reading the goal")).status).toBe(0);
		expect(readLines(at("picks"))[0]).toBe("--json --goal 7");
	});
});

describe("a paused loop on the real tick (#3856)", () => {
	const control = () => at(".refill-loop-control.json");
	const stateFile = () => at(".refill-loop-state.json");
	const pauseControl = () =>
		fs.writeFileSync(
			control(),
			JSON.stringify({
				...JSON.parse(fs.readFileSync(control(), "utf8")),
				paused: { by: "founder", at: 7 },
			}),
		);
	const readState = () => JSON.parse(fs.readFileSync(stateFile(), "utf8"));
	const ticksDone = () =>
		polled(() => fs.existsSync(stateFile()), "a paused tick's state");
	const setCommand = (flag: string) =>
		keptSpawn("concurrent").spawnSync(
			process.execPath,
			[path.join(scripts, "refill-loop.js"), "set", flag],
			{ cwd: dir, env: buildLoopEnv({}), encoding: "utf8" },
		);

	it("clears a stop recorded before this run once it holds the pidfile (#3861)", async () => {
		stub(
			"reap-finished-sessions.js",
			`require("node:fs").appendFileSync(${JSON.stringify(at("reaped"))}, "called\\n");\n`,
		);
		pauseControl();
		fs.writeFileSync(
			stateFile(),
			JSON.stringify({ stopped: { at: 6, reason: "explicit", detail: "x" } }),
		);
		const running = run(1);
		await ticksDone();
		requestStop();
		await settled(running, "paused run");
		expect(readState().stopped.reason).toBe("explicit");
		expect(readState().stopped.at).toBeGreaterThan(6);
		expect(readLines(at("reaped")).length).toBeGreaterThan(0);
	});

	it("launches again on a resume, with no restart (#3943)", async () => {
		pauseControl();
		const running = runAsProcess(1);
		await ticksDone();
		expect(fs.existsSync(at("dispatches"))).toBe(false);

		const resumed = setCommand("--resume");
		expect(resumed.status).toBe(0);
		expect(resumed.stdout).not.toContain("refill loop started");
		const r = await settled(running, "run after a resume");

		expect(r.status).toBe(0);
		expect(readLines(at("dispatches")).join("\n")).toContain("/implement 5");
	});
});

describe("a ticked repo its owner opts out, on the real tick (#4188)", () => {
	const controlFile = () => at(".refill-loop-control.json");
	const readControl = () => JSON.parse(fs.readFileSync(controlFile(), "utf8"));
	const writeConfig = (config: object) =>
		fs.writeFileSync(
			path.join(repo, ".claude", "workflow-core.json"),
			JSON.stringify(config),
		);

	it("unticks it, logged, so opting back in serves it only once ticked again", async () => {
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({ ...readControl(), paused: { by: "founder", at: 7 } }),
		);
		writeConfig({ refillLoop: false });
		const running = run(1);
		await polled(
			() => readControl().scope.repos.length === 0,
			"a tick unticking the opted-out repo",
		);
		writeConfig({});
		requestStop();
		const r = await settled(running, "run past an opt-out");

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`scope change by the refill loop (the opt-out untick): unticked ${repo}; repos before [${repo}], after []`,
		);
		expect(readControl().scope.repos).toEqual([]);
	});
});

describe("a control change on the real tick, under a held lock (#4846, #4188)", () => {
	const controlFile = () => at(".refill-loop-control.json");
	const readControl = () => JSON.parse(fs.readFileSync(controlFile(), "utf8"));
	const wake = () =>
		fs.appendFileSync(at(".refill-loop-wake"), `${Date.now()}\n`);

	it("leaves the untick to the next tick while another writer holds the lock", async () => {
		fs.writeFileSync(
			controlFile(),
			JSON.stringify({ ...readControl(), paused: { by: "founder", at: 7 } }),
		);
		fs.writeFileSync(
			path.join(repo, ".claude", "workflow-core.json"),
			JSON.stringify({ refillLoop: false }),
		);
		const holder = spawnIdleHolder(buildLoopEnv({}));
		try {
			fs.writeFileSync(`${controlFile()}.lock`, String(holder.pid));
			const running = runTicks(2, 1);
			await polled(
				() => fs.existsSync(at(".refill-loop-state.json")),
				"a tick's state",
			);
			expect(readControl().scope.repos).toContain(repo);

			holder.kill();
			wake();
			await polled(
				() => readControl().scope.repos.length === 0,
				"a tick unticking the opted-out repo",
			);
			const r = await settled(running, "run past a held lock");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("the opt-out untick waits for the next tick");
		} finally {
			holder.kill();
		}
	});
});
