// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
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
	check,
	readJsonLines,
	root,
	run,
	runWithout,
	SCRIPT,
	UNTRACED,
} from "./lib/bg-run-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";

bgRunRoot();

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
