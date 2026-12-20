// @vitest-environment node

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	BOUNDED,
	bgRunRoot,
	buildEnv,
	check,
	createDirLate,
	expectMidCommand,
	KILLED_LIFETIME_S,
	parseFirstLine,
	QUICK_BEAT,
	QUICK_THREE_BEATS_S,
	readJsonLines,
	readKillLines,
	readWatcherPids,
	republished,
	root,
	run,
	runFile,
	runsUntilFile,
	runWithout,
	SCRIPT,
	shWaitFor,
	spawnDetached,
	TIGHT_MISSING,
	UNTRACED,
	untilPrinted,
	untilPublished,
	untilVerdict,
	WIDE_MISSING,
} from "./lib/bg-run-testkit.ts";
import { ignoreFailure } from "./lib/caught.js";
import { monotonicMs } from "./lib/clock.js";
import { readText } from "./lib/file-read.js";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { closeCodeOf, exitCodeOf, isDead } from "./lib/process-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { DEADLINE_ENV } from "./lib/suite-ceiling.js";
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
			[
				"run",
				"caughtterm",
				"sh",
				"-c",
				`trap 'exit 0' TERM; echo trapped; sleep ${KILLED_LIFETIME_S}`,
			],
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
			[
				"run",
				"conventional",
				"sh",
				"-c",
				`trap 'exit 143' TERM; echo trapped; sleep ${KILLED_LIFETIME_S}`,
			],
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

describe("the kill log's default location (mantahostels#2691) — outside the job-scoped run_root()", () => {
	const emptyRepo = defineTemplate(emptyRepoTemplate);
	let repo: string;
	let script: string;

	beforeEach(() => {
		repo = emptyRepo.instantiate(
			mkdtempSync(join(tmpdir(), "bg-run-repo-test-")),
		);
		mkdirSync(join(repo, "scripts"));
		script = join(repo, "scripts", "bg-run.sh");
		copyFileSync(SCRIPT, script);
	});

	afterEach(() => {
		rmSync(repo, { recursive: true, force: true });
	});

	it("writes to the repo's git common dir, not run_root(), when WFC_BG_KILL_LOG is unset", () => {
		const runDir = join(repo, "run");
		mkdirSync(runDir, { recursive: true });
		writeFileSync(join(runDir, "out"), "");
		const { status, stdout } = spawnSync(script, ["check", "run"], {
			env: { ...process.env, ...UNTRACED, WFC_BG_ROOT: repo },
			cwd: repo,
			encoding: "utf8",
			...BOUNDED,
		});
		expect(status).toBe(1);
		expect(stdout).toContain("KILLED before the first beat");
		const gitCommon = execFileSync(
			"git",
			["rev-parse", "--path-format=absolute", "--git-common-dir"],
			{ cwd: repo, encoding: "utf8" },
		).trim();
		expect(existsSync(join(gitCommon, "bg-kills.jsonl"))).toBe(true);
		expect(existsSync(join(repo, "kills.jsonl"))).toBe(false);
	});

	it("puts the launch log beside the kill log in the git common dir (mantahostels#2763)", () => {
		spawnSync(script, ["run", "logged", "sh", "-c", "exit 0"], {
			env: { ...process.env, ...UNTRACED, WFC_BG_ROOT: repo },
			cwd: repo,
			encoding: "utf8",
			...BOUNDED,
		});
		const gitCommon = execFileSync(
			"git",
			["rev-parse", "--path-format=absolute", "--git-common-dir"],
			{ cwd: repo, encoding: "utf8" },
		).trim();
		expect(existsSync(join(gitCommon, "bg-launches.jsonl"))).toBe(true);
		expect(existsSync(join(repo, "launches.jsonl"))).toBe(false);
	});

	it("falls back to run_root()/kills.jsonl when git cannot answer at all", () => {
		const fakeBin = join(repo, "fakebin");
		mkdirSync(fakeBin);
		writeFileSync(join(fakeBin, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

		const runDir = join(repo, "run");
		mkdirSync(runDir, { recursive: true });
		writeFileSync(join(runDir, "out"), "");
		const { status, stdout } = spawnSync(script, ["check", "run"], {
			env: {
				...process.env,
				...UNTRACED,
				WFC_BG_ROOT: repo,
				PATH: `${fakeBin}:${process.env.PATH}`,
			},
			cwd: repo,
			encoding: "utf8",
			...BOUNDED,
		});
		expect(status).toBe(1);
		expect(stdout).toContain("KILLED before the first beat");
		expect(existsSync(join(repo, "kills.jsonl"))).toBe(true);
	});
});

describe("the launch log (mantahostels#2763) — the kill log's denominator", () => {
	it("appends one line per run, so survivals are counted and not just kills", () => {
		run(["run", "one", "sh", "-c", "exit 0"]);
		run(["run", "two", "sh", "-c", "exit 0"]);
		const got = readJsonLines(join(root, "launches.jsonl"));
		expect(got.map((l) => l.name)).toEqual(["one", "two"]);
		expect(got.map((l) => l.watcher_ready)).toEqual([true, true]);
	});

	it("carries a started_epoch matching the run's own, so a kill line joins to it", () => {
		run(["run", "joined", "sh", "-c", "exit 0"]);
		const [launch] = readJsonLines(join(root, "launches.jsonl"));
		const started = readFileSync(
			join(root, "joined", "started"),
			"utf8",
		).trim();
		expect(launch.started_epoch).toBe(started);
	});

	it("labels the arm: the escape variable as this process saw it", () => {
		run(["run", "armed", "sh", "-c", "exit 0"], {
			CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP: "1",
		});
		expect(readJsonLines(join(root, "launches.jsonl"))[0].reap_escape).toBe(
			"1",
		);
	});

	it("tells an absent escape from one set to the empty string — a third arm", () => {
		runWithout(
			["CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP"],
			["run", "bare", "sh", "-c", "exit 0"],
		);
		run(["run", "empty", "sh", "-c", "exit 0"], {
			CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP: "",
		});
		const got = readJsonLines(join(root, "launches.jsonl"));
		expect(got.find((l) => l.name === "bare").reap_escape).toBe(null);
		expect(got.find((l) => l.name === "empty").reap_escape).toBe("");
	});

	it("escapes a run name that would otherwise break the JSON", () => {
		run(["run", 'q"b\\s', "sh", "-c", "exit 0"]);
		expect(readJsonLines(join(root, "launches.jsonl"))[0].name).toBe('q"b\\s');
	});

	it("escapes an escape-variable value that would otherwise break the JSON", () => {
		run(["run", "odd", "sh", "-c", "exit 0"], {
			CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP: 'a"b\\c',
		});
		expect(readJsonLines(join(root, "launches.jsonl"))[0].reap_escape).toBe(
			'a"b\\c',
		);
	});

	it("escapes a newline, which would otherwise split one record across two lines", () => {
		run(["run", "nl", "sh", "-c", "exit 0"], {
			CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP: "one\ntwo",
		});
		const got = readJsonLines(join(root, "launches.jsonl"));
		expect(got).toHaveLength(1);
		expect(got[0].reap_escape).toBe("one\ntwo");
	});

	it("records the machine's available memory in MB, and unknown where it cannot be read", () => {
		const meminfo = join(root, "meminfo");
		writeFileSync(meminfo, "MemTotal: 9999 kB\nMemAvailable: 3145728 kB\n");
		expect(
			run(["run", "read", "sh", "-c", "exit 0"], { WFC_BG_MEMINFO: meminfo })
				.status,
		).toBe(0);
		expect(
			run(["run", "unread", "sh", "-c", "exit 0"], {
				WFC_BG_MEMINFO: join(root, "no-meminfo"),
			}).status,
		).toBe(0);
		const got = readJsonLines(join(root, "launches.jsonl"));
		expect(got.find((l) => l.name === "read").mem_available_mb).toBe("3072");
		expect(got.find((l) => l.name === "unread").mem_available_mb).toBe(
			"unknown",
		);
	});

	it("records job_dir_set true under a background job and false without one", () => {
		run(["run", "bg", "sh", "-c", "exit 0"], { CLAUDE_JOB_DIR: root });
		runWithout(["CLAUDE_JOB_DIR"], ["run", "fg", "sh", "-c", "exit 0"]);
		const got = readJsonLines(join(root, "launches.jsonl"));
		expect(got.find((l) => l.name === "bg").job_dir_set).toBe(true);
		expect(got.find((l) => l.name === "fg").job_dir_set).toBe(false);
	});

	it("still runs the command when the log genuinely cannot be written", () => {
		const blocker = join(root, "blocker");
		writeFileSync(blocker, "");
		const ran = run(["run", "unlogged", "sh", "-c", "exit 3"], {
			WFC_BG_LAUNCH_LOG: join(blocker, "launches.jsonl"),
		});
		expect(existsSync(join(blocker, "launches.jsonl"))).toBe(false);
		expect(ran.status).toBe(3);
		expect(ran.stdout).toBe("");
		expect(check("unlogged").stdout).toContain("DONE exit=3");
	});
});

describe("the suite ceiling's backstop (#2704)", () => {
	const monoS = () => Math.floor(monotonicMs() / 1000);

	const wedged = (name: string, ago: number, spawnDelayS = 0) => {
		const deadline = monoS() - ago;
		if (deadline < 0)
			throw new Error(
				`a deadline ${ago} s back is before this host's boot; pin WFC_BG_MONO`,
			);
		return [
			"run",
			name,
			"sh",
			"-c",
			[
				`sleep ${spawnDelayS}`,
				`setsid --fork sh -c ${shellQuote(`echo $$ > ${shellQuote(`${root}/group`)}; exec sleep ${KILLED_LIFETIME_S}`)}`,
				`sleep ${KILLED_LIFETIME_S} & echo $! > ${shellQuote(`${root}/child`)}`,
				shWaitFor(`[ -s ${shellQuote(`${root}/group`)} ]`),
				`echo "${deadline} $(cat ${shellQuote(`${root}/group`)})" > "$${DEADLINE_ENV}"`,
				"echo 'SUITE CEILING — the runner report'",
				"wait",
			].join("; "),
		];
	};

	const readPid = (file: string) =>
		Number(readFileSync(join(root, file), "utf8"));

	const pollLines = (line: RegExp) => {
		const read = readText(join(root, "polls.log"));
		if (read.state === "unreadable") throw read.error;
		return read.state === "read"
			? read.data.split("\n").filter((l) => line.test(l))
			: [];
	};

	const untilThreePasses = (line: string) =>
		shWaitFor(
			`[ "$(cat ${shellQuote(`${root}/polls.log`)} 2>/dev/null | grep -c ${shellQuote(line)})" -ge 3 ]`,
		);

	it("kills the named group and the wrapped tree, and check reads a finished, failed ceiling kill", async () => {
		const child = spawn(SCRIPT, wedged("wedged", 1), {
			env: buildEnv({ ...QUICK_BEAT, WFC_BG_CEILING_GRACE_S: "0" }),
		});
		try {
			await untilPrinted("wedged", "runner report");
			await waitUntil(
				"the run's status",
				() => runFile("wedged", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		for (const got of [check("wedged"), run(["wait", "wedged", "5"])]) {
			expect(got.status).toBe(0);
			expect(got.stdout).toMatch(
				/^DONE exit=137 ceiling-kill: bg-run killed it 0s past its suite deadline$/m,
			);
			expect(got.stdout).toContain("SUITE CEILING — the runner report");
		}
		await waitUntil(
			"the group and the tree to die",
			() => isDead(readPid("group")) && isDead(readPid("child")),
		);
		expect(
			readJsonLines(join(root, "kills.jsonl")).map((l) => l.reason),
		).toEqual(["ceiling"]);
	});

	it("still polls when a late spawn's deadline file lands three polls after launch, and kills the run (#4774)", async () => {
		const child = spawn(SCRIPT, wedged("late", 1, QUICK_THREE_BEATS_S), {
			env: buildEnv({ ...QUICK_BEAT, WFC_BG_CEILING_GRACE_S: "0" }),
		});
		try {
			await waitUntil(
				"the run's status",
				() => runFile("late", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		expect(check("late").stdout).toMatch(
			/^DONE exit=137 ceiling-kill: bg-run killed it 0s past its suite deadline$/m,
		);
		const kills = join(root, "kills.jsonl");
		await waitUntil(
			"the kill record",
			() => existsSync(kills) && readFileSync(kills, "utf8").endsWith("\n"),
		);
		expect(readJsonLines(kills).map((l) => l.reason)).toEqual(["ceiling"]);
	});

	it("spares a group whose leader started before the launch, a recycled pid", async () => {
		const elder = spawn("sleep", [KILLED_LIFETIME_S], {
			detached: true,
			stdio: "ignore",
		});
		const elderPid = elder.pid as number;
		const launchedLater = String(Math.floor(Date.now() / 1000) + 3);
		try {
			const child = spawn(
				SCRIPT,
				[
					"run",
					"recycled",
					"sh",
					"-c",
					`echo "${monoS() - 1} ${elderPid}" > "$${DEADLINE_ENV}"; sleep ${KILLED_LIFETIME_S}`,
				],
				{
					env: buildEnv({
						...QUICK_BEAT,
						WFC_BG_CEILING_GRACE_S: "0",
						WFC_BG_NOW: launchedLater,
					}),
				},
			);
			try {
				await waitUntil(
					"the run's status",
					() => runFile("recycled", "status") !== "",
				);
			} finally {
				child.kill("SIGKILL");
			}

			expect(isDead(elderPid)).toBe(false);
		} finally {
			process.kill(-elderPid, "SIGKILL");
		}
	});

	it("holds the grace at 60 s when the environment asks for more", async () => {
		const graceCapS = 60;
		const child = spawn(SCRIPT, wedged("stretched", 0), {
			env: buildEnv({
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "999",
				WFC_BG_MONO: String(monoS() + graceCapS + 1),
			}),
		});
		try {
			await waitUntil(
				"the run's status",
				() => runFile("stretched", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		expect(check("stretched").stdout).toContain(`killed it ${graceCapS}s past`);
	});

	it("polls at most every 5 s and never past the kill's due time, whatever the heartbeat (#2680)", async () => {
		const child = spawn(SCRIPT, wedged("slowbeat", -8), {
			env: buildEnv({ WFC_BG_CEILING_GRACE_S: "0", WFC_BG_HEARTBEAT_S: "600" }),
		});
		try {
			await waitUntil(
				"the run's status",
				() => runFile("slowbeat", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		expect(check("slowbeat").stdout).toContain("ceiling-kill");
		const naps = pollLines(/^nap /).map((l) => Number(l.slice(4)));
		expect(naps.length).toBeGreaterThan(0);
		expect(naps.every((n) => n <= 5)).toBe(true);
		expect(naps.some((n) => n < 5)).toBe(true);
	});

	it("never kills a run whose deadline the wall clock has passed but the monotonic clock has not (#2886)", () => {
		const got = run(
			[
				"run",
				"resumed",
				"sh",
				"-c",
				`echo "1001 $$" > "$${DEADLINE_ENV}"; ${untilThreePasses("^nap ")}; echo finished`,
			],
			{
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "0",
				WFC_BG_MONO: "1000",
				WFC_BG_NOW: String(Math.floor(Date.now() / 1000) + 86_400),
			},
		);

		expect(got.status).toBe(0);
		expect(check("resumed").stdout).toMatch(/^DONE exit=0$/m);
		expect(pollLines(/^nap /).length).toBeGreaterThanOrEqual(3);
		expect(existsSync(join(root, "kills.jsonl"))).toBe(false);
	});

	it("logs once, never per poll, when the monotonic clock will not read (#3160)", () => {
		const got = run(
			[
				"run",
				"clockless",
				"sh",
				"-c",
				`echo "1 $$" > "$${DEADLINE_ENV}"; ${untilThreePasses("^mono-unread$")}; echo finished`,
			],
			{
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "0",
				WFC_BG_MONO: "unreadable",
			},
		);

		expect(got.status).toBe(0);
		const out = check("clockless").stdout;
		expect(out).toMatch(/^DONE exit=0$/m);
		expect(
			out.match(
				/^bg-run: the monotonic clock would not read \(#2886\), so the suite ceiling's backstop skips each poll it fails on \(#3160\)$/gm,
			),
		).toHaveLength(1);
		expect(pollLines(/^mono-unread$/).length).toBeGreaterThanOrEqual(2);
		expect(existsSync(join(root, "kills.jsonl"))).toBe(false);
	});

	it("never kills a command that writes no deadline file", () => {
		const got = run(
			[
				"run",
				"plain",
				"sh",
				"-c",
				`sleep ${QUICK_THREE_BEATS_S}; echo finished`,
			],
			{
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "0",
			},
		);

		expect(got.status).toBe(0);
		expect(check("plain").stdout).toMatch(/^DONE exit=0$/m);
		expect(existsSync(join(root, "kills.jsonl"))).toBe(false);
	});
});

describe("what it refuses to answer", () => {
	it("refuses a name it has never run, rather than calling it killed", () => {
		const got = check("never-ran", TIGHT_MISSING);
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("no run named");
	});

	it("refuses an unreadable status file rather than reporting a blank code", () => {
		run(["run", "corrupt", "sh", "-c", "exit 0"]);
		writeFileSync(join(root, "corrupt", "status"), "garbage\n");
		const got = check("corrupt");
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("unreadable");
	});

	it("clears a previous run's status, so a re-run is not read as finished", async () => {
		run(["run", "reused", "sh", "-c", "exit 0"]);
		expect(check("reused").stdout).toContain("DONE");
		const oldToken = runFile("reused", "token");

		const child = spawn(SCRIPT, ["run", "reused", "sleep", KILLED_LIFETIME_S], {
			env: buildEnv(),
		});
		await waitUntil("the re-run to publish", republished("reused", oldToken));
		expect(check("reused").stdout).toContain("RUNNING");
		child.kill("SIGKILL");
	});
});

describe("a run whose root moved between launch and check", () => {
	it("is found under the root it was launched into, not the one check resolves", () => {
		const launchRoot = join(root, "launch-root");
		run(["run", "moved", "sh", "-c", "exit 7"], {
			WFC_BG_ROOT: launchRoot,
		});
		const got = check("moved");
		expect(got.stderr).not.toContain("no run named");
		expect(got.stdout).toContain("DONE exit=7");
	});

	it("gives `wait` the same, not just `check`", () => {
		const launchRoot = join(root, "launch-root-wait");
		run(["run", "moved-wait", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: launchRoot,
		});
		const got = run(["wait", "moved-wait", "3"]);
		expect(got.stderr).not.toContain("no run named");
		expect(parseFirstLine(got.stdout)).toContain("DONE exit=0");
	});

	it("prefers a run in the resolved root over the pinned one", () => {
		run(["run", "twice", "sh", "-c", "exit 7"], {
			WFC_BG_ROOT: join(root, "old-root"),
		});
		const live = join(root, "twice");
		mkdirSync(live, { recursive: true });
		writeFileSync(join(live, "beat"), "");
		writeFileSync(join(live, "out"), "");
		writeFileSync(join(live, "status"), "exit=0\n");
		expect(check("twice").stdout).toContain("DONE exit=0");
	});

	it("records the root it launched into, on every launch", () => {
		const other = join(root, "other-root");
		run(["run", "logged", "sh", "-c", "exit 0"]);
		run(["run", "logged-elsewhere", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: other,
		});
		const got = readJsonLines(join(root, "launches.jsonl"));
		expect(got.find((l) => l.name === "logged").run_root).toBe(root);
		expect(got.find((l) => l.name === "logged-elsewhere").run_root).toBe(other);
	});

	it("reads the launch line for THIS name, not merely the newest one", () => {
		run(["run", "wanted", "sh", "-c", "exit 5"], {
			WFC_BG_ROOT: join(root, "early-root"),
		});
		const lateRoot = join(root, "late-root");
		run(["run", "unwanted", "sh", "-c", "exit 1"], {
			WFC_BG_ROOT: lateRoot,
		});
		const decoy = join(lateRoot, "wanted");
		mkdirSync(decoy, { recursive: true });
		writeFileSync(join(decoy, "beat"), "");
		writeFileSync(join(decoy, "out"), "");
		writeFileSync(join(decoy, "status"), "exit=1\n");

		expect(check("wanted").stdout).toContain("DONE exit=5");
	});

	it("takes the newest launch line when one name carries several", () => {
		run(["run", "twice-pinned", "sh", "-c", "exit 5"], {
			WFC_BG_ROOT: join(root, "first-root"),
		});
		run(["run", "twice-pinned", "sh", "-c", "exit 6"], {
			WFC_BG_ROOT: join(root, "second-root"),
		});
		expect(check("twice-pinned").stdout).toContain("DONE exit=6");
	});

	it("says the launch line's root is gone too, rather than just 'no run'", () => {
		const launchRoot = join(root, "doomed-root");
		run(["run", "vanished", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: launchRoot,
		});
		rmSync(join(launchRoot, "vanished"), { recursive: true, force: true });
		const got = check("vanished", {
			WFC_BG_MISSING_S: "0.4",
			WFC_BG_MISSING_POLL_S: "0.05",
		});
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("gone too");
		expect(got.stderr).toContain(join(launchRoot, "vanished"));
	});

	it("re-resolves on every poll, so a directory landing late in the pinned root is found", () => {
		const launchRoot = join(root, "late-pinned-root");
		run(["run", "late", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: launchRoot,
		});
		rmSync(join(launchRoot, "late"), { recursive: true, force: true });
		createDirLate(join(launchRoot, "late"), true);
		const got = check("late", WIDE_MISSING);
		expect(got.stderr).not.toContain("no run named");
		expect(got.stdout).toContain("DONE exit=0");
	});

	it("still refuses a name no launch line names either", () => {
		run(["run", "elsewhere", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: join(root, "some-root"),
		});
		const got = check("not-that-one", TIGHT_MISSING);
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("no run named");
	});
});
