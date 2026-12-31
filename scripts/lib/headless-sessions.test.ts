// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	ADMITTED_AUTH,
	REFUSED_AUTH,
	writeSeatHelper,
} from "./auth-status-fake.ts";
import { headlessStore } from "./headless-runs-testkit.ts";
import { launch as launchRun } from "./headless-sessions.js";
import {
	buildEnv,
	cli,
	config,
	flag,
	KEY,
	KEY_VAR,
	launch,
	readSeenOrNull,
	refill,
	seat,
	secrets,
	target,
	tmp,
} from "./headless-sessions-testkit.ts";
import { buildPlanSettings } from "./model-table.js";
import { transcriptPath } from "./project-slug.js";
import { writeBuildTranscript } from "./resume-io-fake.ts";
import {
	breakCanaryPath,
	buildLockoutRepo,
} from "./settings-lockout-testkit.ts";
import { waitUntil } from "./wait-for.ts";

const dispatcherJobId = (stdout: string) =>
	spawnSync(
		"bash",
		[
			"-c",
			`head -1 | sed -E 's/\\x1b\\[[0-9;]*[A-Za-z]//g' | grep -oE '[0-9a-f]{8}' | tail -1`,
		],
		{ input: stdout, encoding: "utf8" },
	).stdout.trim();

describe("refusing a command line", () => {
	it.each([
		[
			"a launch with no --budget",
			["launch", "--key", "K", "--cwd", ".", "go"],
			"launch needs --key, --cwd, a --budget above 0",
		],
		[
			"a budget of nothing",
			["launch", "--key", "K", "--cwd", ".", "--budget", "0", "go"],
			"a --budget above 0",
		],
		[
			"a second prompt",
			["launch", "--key", "K", "--cwd", ".", "--budget", "1", "a", "b"],
			"unexpected argument: b",
		],
		["an unknown flag", ["launch", "--model", "x"], "unknown flag: --model"],
		["a stop naming no job", ["stop"], "missing argument"],
		["an unknown command", ["kill", "j1"], "unknown command: kill"],
	])(
		"refuses %s with exit 2 and the usage, launching nothing",
		async (_, args, says) => {
			const r = await cli(args);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(says);
			expect(r.stderr).toContain("headless-sessions.js launch --key <key var>");
			expect(readSeenOrNull()).toBeNull();
		},
	);
});

const ROUTING = path.resolve(
	__dirname,
	"../fixtures/model-routing/fixture.json",
);
const RESUMED = "0f0e0d0c-0000-4000-8000-000000000000";

const startedOn = async (
	args: string[],
	extra: Record<string, string> = {},
) => {
	const r = await cli(
		["launch", "--key", KEY_VAR, "--cwd", target, "--budget", "3", ...args],
		{ WFC_MODEL_ROUTING: ROUTING, ...extra },
	);
	expect(r.status).toBe(0);
	await waitUntil("the fake claude's call", readSeenOrNull);
	const argv = readSeenOrNull()?.argv ?? [];
	return [flag(argv, "--model"), flag(argv, "--effort")];
};

describe("the model a run starts on", () => {
	const Overflow = ["test-opus-2[1m]", "high"];

	it("is the overflow row's for a session that is no build", async () => {
		expect(await startedOn(["/triage 7"])).toEqual(Overflow);
	});

	it("is the overflow row's for a build session under burn mode", async () => {
		const marker = path.join(tmp, "burn-mode");
		fs.writeFileSync(marker, "");
		expect(
			await startedOn(["/implement 7"], { WFC_BURN_MARKER: marker }),
		).toEqual(Overflow);
	});

	it("is the overflow row's for a copy-draft ticket's build (#8723)", async () => {
		expect(await startedOn(["--copy-draft", "/implement 7"])).toEqual(Overflow);
	});

	it("is the one a resumed build session started on", async () => {
		writeBuildTranscript(transcriptPath(seat, target, RESUMED));
		expect(await startedOn(["--resume", RESUMED, "the answer"])).toEqual([
			"test-fable-1[1m]",
			"low",
		]);
	});

	it("is the overflow row's for a resumed session that is no build", async () => {
		writeBuildTranscript(transcriptPath(seat, target, RESUMED), {
			command: "/triage",
		});
		expect(await startedOn(["--resume", RESUMED, "the answer"])).toEqual(
			Overflow,
		);
	});
});

describe("launch", () => {
	it("prints a job id the dispatcher's parse reads, and spawns claude -p with the run's flags", async () => {
		const r = await launch({
			WFC_SECRETS_FILE: "",
			XDG_CONFIG_HOME: config,
			WFC_MODEL_ROUTING: ROUTING,
		});
		expect(r.status).toBe(0);
		const jobId = dispatcherJobId(r.stdout);
		expect(jobId).toMatch(/^[0-9a-f]{8}$/);
		expect(r.stdout.split("\n")[0]).toBe(jobId);
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen) throw new Error("fake never ran");
		expect(seen.argv[0]).toBe("-p");
		expect(seen.argv.at(-1)).toBe("/implement 7");
		expect(flag(seen.argv, "--output-format")).toBe("stream-json");
		expect(seen.argv).toContain("--verbose");
		expect(flag(seen.argv, "--max-budget-usd")).toBe("12.5");
		expect(flag(seen.argv, "--model")).toBe("test-fable-1[1m]");
		expect(flag(seen.argv, "--effort")).toBe("low");
		vi.stubEnv("WFC_MODEL_ROUTING", ROUTING);
		expect(JSON.parse(flag(seen.argv, "--settings")).modelSettings).toEqual(
			buildPlanSettings(false).modelSettings,
		);
		vi.unstubAllEnvs();
		expect(flag(seen.argv, "--append-system-prompt")).toContain("needs input:");
		const sessionId = flag(seen.argv, "--session-id");
		expect(r.stdout.split("\n")[1]).toBe(`session ${sessionId}`);
		expect(fs.realpathSync(seen.cwd)).toBe(fs.realpathSync(target));
		expect(seen.stdin).toBe("/dev/null");
		expect(seen.env.CLAUDE_CONFIG_DIR).toBe(seat);
		expect(seen.env.CLAUDE_JOB_DIR).toBe(
			path.join(refill, ".headless-runs", jobId, "job"),
		);
		expect(fs.existsSync(path.join(seen.env.CLAUDE_JOB_DIR, "tmp"))).toBe(true);
		expect(
			fs.readFileSync(path.join(path.dirname(secrets), ".gitignore"), "utf8"),
		).toBe("*\n");
		expect(seen.argv).not.toContain("-n");
		expect(seen.env.WFC_NAME_PREFIX).toBe("Overflow · ");
		expect(seen.env.WFC_NAME_PREFIX_SESSION).toBe(sessionId);
		expect(seen.env.WFC_OVERFLOW_SESSION).toBe(sessionId);
		expect(seen.env.WFC_OVERFLOW_KEY_VAR).toBe(KEY_VAR);
		expect(seen.argv).not.toContain("--resume");
	});

	it("resumes a session on the same seat and key, under the name given with the overflow prefix once (#4580, #3701)", async () => {
		const r = await cli([
			"launch",
			"--key",
			KEY_VAR,
			"--cwd",
			target,
			"--budget",
			"3",
			"--name",
			"Overflow · /implement 7",
			"--resume",
			"0f0e0d0c-0000-4000-8000-000000000000",
			"the answer",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout.split("\n")[1]).toBe(
			"session 0f0e0d0c-0000-4000-8000-000000000000",
		);
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen) throw new Error("fake never ran");
		expect(seen.argv[0]).toBe("-p");
		expect(flag(seen.argv, "--resume")).toBe(
			"0f0e0d0c-0000-4000-8000-000000000000",
		);
		expect(seen.argv).not.toContain("--session-id");
		expect(seen.argv).not.toContain("--bg");
		expect(flag(seen.argv, "-n")).toBe("Overflow · /implement 7");
		expect(seen.env.WFC_NAME_PREFIX_SESSION).toBe(
			"0f0e0d0c-0000-4000-8000-000000000000",
		);
		expect(seen.helped).toBe(KEY);
		expect(seen.env.CLAUDE_CONFIG_DIR).toBe(seat);
		expect(seen.argv.slice(-2)).toEqual(["--", "the answer"]);
	});

	it("refuses a resume in a worktree whose own canary line cannot start, naming the restore and running nothing (#4752)", async () => {
		const at = buildLockoutRepo(tmp).cutWorktree("broken", breakCanaryPath);
		const r = await cli([
			"launch",
			"--key",
			KEY_VAR,
			"--cwd",
			at,
			"--budget",
			"3",
			"--resume",
			"0f0e0d0c-0000-4000-8000-000000000000",
			"the answer",
		]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("self-plugin-canray.sh");
		expect(r.stderr).toContain(
			`\`git -C ${at} checkout origin/main -- .claude/settings.json\``,
		);
		expect(readSeenOrNull()).toBeNull();
	});

	it("passes a dash-led prompt to claude after `--`, never as an option (#4671)", async () => {
		const r = await cli([
			"launch",
			"--key",
			KEY_VAR,
			"--cwd",
			target,
			"--budget",
			"3",
			"--name=- go with (A)",
			"--",
			"- go with (A)",
		]);
		expect(r.status).toBe(0);
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen) throw new Error("fake never ran");
		expect(seen.argv.slice(-2)).toEqual(["--", "- go with (A)"]);
	});

	it("hands the key through the settings' apiKeyHelper alone: in neither the child's environment nor the caller's", async () => {
		const r = await launch({
			ANTHROPIC_API_KEY: "sk-caller-own",
			[KEY_VAR]: "sk-caller-copy",
			CLAUDE_CODE_SESSION_ID: "caller-session",
		});
		expect(r.status).toBe(0);
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen) throw new Error("fake never ran");
		expect(JSON.parse(flag(seen.argv, "--settings")).apiKeyHelper).toMatch(
			new RegExp(`overflow-key\\.js ${KEY_VAR} `),
		);
		expect(seen.helped).toBe(KEY);
		expect(Object.values(seen.env)).not.toContain(KEY);
		expect(seen.env.ANTHROPIC_API_KEY).toBeUndefined();
		expect(seen.env[KEY_VAR]).toBeUndefined();
		expect(seen.env.CLAUDE_CODE_SESSION_ID).toBeUndefined();
		expect(r.stdout + r.stderr).not.toContain(KEY);
	});

	it("adds impeccable to the seat's settings for a design pass, keeping the key helper (#8183)", async () => {
		const r = await cli([
			"launch",
			"--key",
			KEY_VAR,
			"--cwd",
			target,
			"--budget",
			"12.5",
			"--design",
			"/implement 7",
		]);
		expect(r.status, r.stderr).toBe(0);
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen) throw new Error("fake never ran");
		const settings = JSON.parse(flag(seen.argv, "--settings"));
		expect(settings.enabledPlugins).toEqual({ "impeccable@impeccable": true });
		expect(settings.apiKeyHelper).toMatch(
			new RegExp(`overflow-key\\.js ${KEY_VAR} `),
		);
	});

	it("leaves the launcher's root out of the child's environment (#4595)", async () => {
		const r = await launch({
			WFC_REPO_ROOT: "/the/launcher",
			CLAUDE_PROJECT_DIR: "/the/launcher",
			WFC_DISPATCH_ROOT: "/the/launcher",
		});
		expect(r.status).toBe(0);
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen) throw new Error("fake never ran");
		expect(seen.env.WFC_REPO_ROOT).toBeUndefined();
		expect(seen.env.CLAUDE_PROJECT_DIR).toBeUndefined();
		expect(seen.env.WFC_DISPATCH_ROOT).toBeUndefined();
	});

	it("starts the session on the wall clocks, whatever test clocks its launcher carries (#5615)", async () => {
		const r = await launch({
			WFC_NOW: "2020-01-01T00:00:00Z",
			WFC_STEP_MS: "5",
		});
		expect(r.status).toBe(0);
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen) throw new Error("fake never ran");
		expect(seen.env.WFC_NOW).toBeUndefined();
		expect(seen.env.WFC_STEP_MS).toBeUndefined();
	});

	it("leaves the key out of the launching process's own environment", async () => {
		for (const [k, v] of Object.entries(buildEnv())) vi.stubEnv(k, v);
		const launched = launchRun({
			keyVar: KEY_VAR,
			cwd: target,
			budgetUsd: 1,
			prompt: "/implement 7",
		});
		expect("record" in launched).toBe(true);
		expect(Object.values(process.env)).not.toContain(KEY);
		await waitUntil("the fake claude's call", readSeenOrNull);
		expect(readSeenOrNull()?.helped).toBe(KEY);
	});

	it.each([
		["no secrets file", () => fs.rmSync(secrets)],
		[
			"a secrets file without the variable",
			() => fs.writeFileSync(secrets, "OTHER=1\n"),
		],
	])(
		"refuses with %s, naming the variable, and spawns nothing",
		async (_, setUp) => {
			setUp();
			const r = await launch();
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(/^REFUSED: .*WFC_TEST_OVERFLOW_KEY/);
			expect(r.stdout).toBe("");
			expect(readSeenOrNull()).toBeNull();
			expect(fs.existsSync(path.join(refill, ".headless-runs"))).toBe(false);
		},
	);

	it("refuses a key no overflow line declares", async () => {
		const r = await launch({}, "WFC_NO_KEY");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("WFC_NO_KEY is not an overflow seat's key");
		expect(readSeenOrNull()).toBeNull();
	});
});

describe("the launch's auth (#2236)", () => {
	const refused = REFUSED_AUTH.filter(([name]) => name !== "ANTHROPIC_API_KEY");

	it.each(refused)(
		"refuses under %s, spawning nothing",
		async (name, extra) => {
			const r = await launch(extra);
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(new RegExp(`^REFUSED: .*${name} is set.*#2236`));
			expect(readSeenOrNull()).toBeNull();
			expect(fs.existsSync(headlessStore(refill))).toBe(false);
		},
	);

	it("refuses an apiKeyHelper in the seat's own settings", async () => {
		writeSeatHelper(seat);
		const r = await launch();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("apiKeyHelper");
		expect(readSeenOrNull()).toBeNull();
	});

	it.each([
		...ADMITTED_AUTH,
		["ANTHROPIC_API_KEY", { ANTHROPIC_API_KEY: "k" }] as const,
	])("launches on %s", async (_name, extra) => {
		expect((await launch({ ...extra })).status).toBe(0);
		await waitUntil("the fake claude's call", readSeenOrNull);
	});
});
