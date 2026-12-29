// @vitest-environment node

import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	check,
	expectMidCommand,
	KILLED_LIFETIME_S,
	QUICK_BEAT,
	readJsonLines,
	readKillLines,
	readWatcherPids,
	republished,
	root,
	run,
	runFile,
	runsUntilFile,
	SCRIPT,
	spawnDetached,
	untilPrinted,
	untilPublished,
	untilVerdict,
} from "./lib/bg-run-testkit.ts";
import { ignoreFailure } from "./lib/caught.js";
import { closeCodeOf, exitCodeOf } from "./lib/process-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("the detached watcher (mantahostels#2691) — a kill recorded with no `check` ever called", () => {
	function startedEpoch(name: string) {
		return runFile(name, "started");
	}

	const watcherAlive = (token: string) => readWatcherPids(token).length > 0;

	async function killedOnce(name: string) {
		const readOwnKillLines = () =>
			readKillLines().filter((l) => l.name === name);
		await waitUntil(
			`${name}'s kill record`,
			() => readOwnKillLines().length > 0,
		);
		return readOwnKillLines();
	}

	async function untilWatched(name: string) {
		await untilPublished(name);
		const token = runFile(name, "token");
		await waitUntil(`${name}'s watcher to start`, () => watcherAlive(token));
		return token;
	}

	// #8633
	const exitsOnTerm = (code: number) => [
		"sh",
		"-c",
		`trap ${shellQuote(`exit ${code}`)} TERM; (echo trapped; exec sleep ${KILLED_LIFETIME_S})`,
	];

	it("appends the kill record on its own — no `check` call anywhere in this test", async () => {
		const child = spawn(
			SCRIPT,
			["run", "unwatched", "sleep", KILLED_LIFETIME_S],
			{
				env: buildEnv(QUICK_BEAT),
			},
		);
		await untilWatched("unwatched");
		expectMidCommand("unwatched", child.pid);
		child.kill("SIGKILL");

		const lines = await killedOnce("unwatched");
		expect(lines).toHaveLength(1);
		expect(lines[0].reason).toBe("stale-beat");
		expect(lines[0].signal).toBe("unknown");
	});

	it("does not poison a reused name's new run when the old run's watcher outlives it", async ({
		skip,
	}) => {
		const first = spawn(SCRIPT, ["run", "reused", "sleep", KILLED_LIFETIME_S], {
			env: buildEnv(),
		});
		await untilWatched("reused");
		const firstStarted = startedEpoch("reused");
		expectMidCommand("reused", first.pid);
		first.kill("SIGKILL");

		const go = join(root, "go");
		const firstToken = runFile("reused", "token");
		const second = spawn(
			SCRIPT,
			["run", "reused", "sh", "-c", runsUntilFile(go)],
			{
				env: buildEnv(),
			},
		);
		await waitUntil(
			"the relaunch to republish",
			republished("reused", firstToken),
		);

		await waitUntil("the old watcher to exit", () => !watcherAlive(firstToken));

		const secondStarted = startedEpoch("reused");
		if (secondStarted === "" || secondStarted === firstStarted) {
			writeFileSync(go, "");
			skip();
		}
		const lines = readKillLines().filter(
			(l) => l.name === "reused" && l.started_epoch === secondStarted,
		);
		expect(lines).toHaveLength(0);
		expect(check("reused").status).toBe(2);

		const exited = exitCodeOf(second);
		writeFileSync(go, "");
		await exited;
	});

	it("tells the two runs apart when the relaunch shares the old run's launch second (mantahostels#3147)", async () => {
		const pinnedClockEnv = buildEnv({
			...QUICK_BEAT,
			WFC_BG_NOW: "1700000000",
		});

		const { pid: firstPid } = spawnDetached(
			["run", "samesec", "sh", "-c", `echo up; sleep ${KILLED_LIFETIME_S}`],
			pinnedClockEnv,
		);
		const go = join(root, "go");
		let second: ReturnType<typeof spawn> | undefined;
		try {
			await untilPrinted("samesec", "up");
			const firstToken = await untilWatched("samesec");
			const firstStarted = startedEpoch("samesec");

			second = spawn(
				SCRIPT,
				["run", "samesec", "sh", "-c", runsUntilFile(go)],
				{ env: pinnedClockEnv },
			);
			await waitUntil(
				"the relaunch to republish",
				republished("samesec", firstToken),
			);
			expect(startedEpoch("samesec")).toBe(firstStarted);
			expectMidCommand("samesec", firstPid);
			process.kill(-firstPid, "SIGKILL");

			await waitUntil(
				"the old watcher to exit",
				() => !watcherAlive(firstToken),
			);
			expect(existsSync(join(root, "samesec", "status"))).toBe(false);
			expect(readKillLines().filter((l) => l.name === "samesec")).toHaveLength(
				0,
			);
		} finally {
			ignoreFailure(() => process.kill(-firstPid, "SIGKILL"));
			writeFileSync(go, "");
		}

		const relaunch = second;
		if (relaunch && relaunch.exitCode === null && relaunch.signalCode === null)
			await exitCodeOf(relaunch);
	});

	it("records nothing against a relaunch that republishes between the old watcher's token check and its record (#1352)", async () => {
		const gate = join(root, "gate");
		const { pid: firstPid } = spawnDetached(
			["run", "gapped", "sleep", KILLED_LIFETIME_S],
			buildEnv({ ...QUICK_BEAT, WFC_BG_WATCH_GATE: gate }),
		);
		let secondPid: number | undefined;
		try {
			const firstToken = await untilWatched("gapped");
			expectMidCommand("gapped", firstPid);
			process.kill(-firstPid, "SIGKILL");
			await waitUntil("the old watcher to pass its token check", () =>
				existsSync(`${gate}.waiting`),
			);

			secondPid = spawnDetached(
				["run", "gapped", "sleep", KILLED_LIFETIME_S],
				buildEnv(QUICK_BEAT),
			).pid;
			await waitUntil(
				"the relaunch to republish",
				republished("gapped", firstToken),
			);
			const secondStarted = startedEpoch("gapped");
			writeFileSync(gate, "");
			await waitUntil(
				"the old watcher to exit",
				() => !watcherAlive(firstToken),
			);

			expect(readKillLines().filter((l) => l.name === "gapped")).toHaveLength(
				0,
			);
			expect(existsSync(join(root, "gapped", ".kill-recorded"))).toBe(false);

			await untilWatched("gapped");
			expectMidCommand("gapped", secondPid);
			process.kill(-secondPid, "SIGKILL");
			await waitUntil("the relaunch's own kill to be recorded", () =>
				readKillLines().some((l) => l.name === "gapped"),
			);
			const lines = readKillLines().filter((l) => l.name === "gapped");
			expect(lines).toHaveLength(1);
			expect(lines[0].started_epoch).toBe(secondStarted);
		} finally {
			for (const pid of [firstPid, secondPid])
				if (pid !== undefined)
					ignoreFailure(() => process.kill(-pid, "SIGKILL"));
		}
	});

	it("records SIGTERM as the signal, distinct from an uncatchable SIGKILL's 'unknown'", async () => {
		const { pid } = spawnDetached(
			["run", "termed", "sh", "-c", `echo up; sleep ${KILLED_LIFETIME_S}`],
			buildEnv(QUICK_BEAT),
		);
		await untilWatched("termed");
		await untilPrinted("termed", "up");
		expectMidCommand("termed", pid);
		process.kill(-pid, "SIGTERM");

		const lines = await killedOnce("termed");
		expect(lines).toHaveLength(1);
		expect(lines[0].signal).toBe("TERM");
	});

	it("reports DONE, not KILLED, when TERM reaches the wrapper alone and the command finishes before the deferred trap runs (mantahostels#2747)", async () => {
		const go = join(root, "go");
		const child = spawn(
			SCRIPT,
			["run", "aloneterm", "sh", "-c", `echo up; ${runsUntilFile(go)}`],
			{ env: buildEnv() },
		);
		if (child.pid === undefined) throw new Error("spawn did not return a pid");
		await untilPrinted("aloneterm", "up");
		const done = closeCodeOf(child);
		process.kill(child.pid, "SIGTERM");
		writeFileSync(go, "");
		await done;

		const got = check("aloneterm");
		expect(got.stdout).toContain("DONE exit=0");
		expect(existsSync(join(root, "aloneterm", "status"))).toBe(true);
		expect(existsSync(join(root, "aloneterm", ".signal"))).toBe(false);

		expect(readKillLines().filter((l) => l.name === "aloneterm")).toHaveLength(
			0,
		);
	});

	it("records SIGHUP as the signal, same as the SIGTERM shape above (mantahostels#2749)", async () => {
		const { pid } = spawnDetached(
			["run", "hupped", "sh", "-c", `echo up; sleep ${KILLED_LIFETIME_S}`],
			buildEnv(QUICK_BEAT),
		);
		await untilWatched("hupped");
		await untilPrinted("hupped", "up");
		expectMidCommand("hupped", pid);
		process.kill(-pid, "SIGHUP");

		const lines = await killedOnce("hupped");
		expect(lines).toHaveLength(1);
		expect(lines[0].signal).toBe("HUP");
	});

	it("reports DONE with no kill record when a whole-tree TERM is caught by the wrapped command, which exits by choice (mantahostels#2749)", async () => {
		const { child, pid } = spawnDetached(
			["run", "caughtterm", ...exitsOnTerm(0)],
			buildEnv(),
		);
		await untilPrinted("caughtterm", "trapped");
		const done = closeCodeOf(child);
		expectMidCommand("caughtterm", pid);
		process.kill(-pid, "SIGTERM");
		await done;

		const got = check("caughtterm");
		expect(got.stdout).toContain("DONE exit=0");
		expect(got.status).toBe(0);
		expect(existsSync(join(root, "caughtterm", ".signal"))).toBe(false);
		expect(readKillLines().filter((l) => l.name === "caughtterm")).toHaveLength(
			0,
		);
	});

	it("reads a whole-tree TERM as KILLED when the trapping command follows the 128+signum convention (mantahostels#2749)", async () => {
		const { pid } = spawnDetached(
			["run", "conventional", ...exitsOnTerm(143)],
			buildEnv(QUICK_BEAT),
		);
		await untilWatched("conventional");
		await untilPrinted("conventional", "trapped");
		expectMidCommand("conventional", pid);
		process.kill(-pid, "SIGTERM");

		const lines = await killedOnce("conventional");
		expect(lines).toHaveLength(1);
		expect(lines[0].signal).toBe("TERM");
		expect(existsSync(join(root, "conventional", ".signal"))).toBe(true);
		expect(existsSync(join(root, "conventional", "status"))).toBe(false);

		const got = await untilVerdict("conventional");
		expect(got.stdout).toContain("KILLED");
		expect(got.stdout).not.toContain("DONE");
	});

	it("records a kill landing the moment the run publishes, its watcher's fork held late (#2110)", async () => {
		const gate = join(root, "fork-gate");
		const { pid } = spawnDetached(
			["run", "late", "sleep", KILLED_LIFETIME_S],
			buildEnv({ ...QUICK_BEAT, WFC_BG_WATCH_FORK_GATE: gate }),
		);
		await waitUntil("late's watcher fork to be held", () =>
			existsSync(`${gate}.waiting`),
		);
		writeFileSync(gate, "");
		await waitUntil(
			"late's run to publish",
			() => runFile("late", "token") !== "",
		);
		expectMidCommand("late", pid);
		process.kill(-pid, "SIGKILL");

		await waitUntil("late's kill record", () =>
			readKillLines().some((l) => l.name === "late"),
		);
		const kills = readKillLines().filter((l) => l.name === "late");
		expect(kills).toHaveLength(1);
		expect(
			readJsonLines(join(root, "launches.jsonl"))
				.filter((l) => l.name === "late")
				.map((l) => l.started_epoch),
		).toEqual([kills[0].started_epoch]);
	});

	it("publishes without its watcher once WATCH_READY_S runs out, the run itself unaffected, its launch line watcher_ready false (#2110, #2276)", () => {
		const gate = join(root, "fork-gate");
		const got = run(["run", "unready", "true"], {
			WFC_BG_WATCH_FORK_GATE: gate,
			WFC_BG_WATCH_READY_S: "0.2",
		});
		expect(got.status).toBe(0);
		expect(runFile("unready", "status")).toBe("exit=0");
		expect(
			readdirSync(join(root, "unready")).filter((f) =>
				f.startsWith(".watching"),
			),
		).toEqual([]);
		expect(readJsonLines(join(root, "launches.jsonl"))[0].watcher_ready).toBe(
			false,
		);
		writeFileSync(gate, "");
	});
});
