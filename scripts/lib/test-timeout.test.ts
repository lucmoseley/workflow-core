// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import {
	defineTemplate,
	mkDirOutsideRepo,
	mkScratchDir,
} from "./git-fixture.ts";
import { runCore } from "./guard-core-testkit.ts";

const PACKAGE = {
	scripts: {
		test: "node scripts/run-vitest.js",
		"test:changed": "node scripts/run-vitest.js --changed",
		"test:py": "node scripts/run-pytest.js",
		lint: "biome check .",
	},
};

const repoWith = (pkg: object) =>
	defineTemplate((root) => {
		execFileSync("git", ["init", "-q", "-b", "main", "."], { cwd: root });
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg));
	});

const repo = repoWith(PACKAGE);
const plainRepo = repoWith({ scripts: { test: "vitest run" } });

let dir: string;

const runWithLogs = (
	toolInput: Record<string, unknown>,
	{
		env = {},
		agent,
		cwd = dir,
	}: { env?: Record<string, string>; agent?: string; cwd?: string } = {},
) =>
	runCore(
		"guard-test-timeout",
		{
			session_id: "test",
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input: toolInput,
			...(agent ? { agent_id: agent } : {}),
		},
		{ root: dir, cwd, env },
	);

const run = (...args: Parameters<typeof runWithLogs>) =>
	runWithLogs(...args).output;

const refusal = (command: string, timeout: unknown = 600_000) =>
	refusalFrom(dir, command, timeout);

const refusalFrom = (
	cwd: string,
	command: string,
	timeout: unknown = 600_000,
) => {
	const out = run({ command, timeout }, { cwd });
	return out?.permissionDecision === "deny"
		? (out.permissionDecisionReason ?? "")
		: null;
};

beforeEach(() => {
	dir = repo.instantiate(mkScratchDir("test-timeout-"));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a session's own snapshot test run over 15 s", () => {
	it.each([
		["a touched run", "npm run test"],
		["a named run", "npm run test -- scripts/a.test.ts scripts/b.test.ts"],
		["a changed run", "npm run test:changed"],
		["the wrapper itself", "node scripts/run-vitest.js scripts/a.test.ts"],
		["a run inside bg-run.sh", "scripts/bg-run.sh run t npm run test"],
		["a run piped to tail", "npm run test 2>&1 | tail -40"],
		[
			"a run under a heap cap",
			"NODE_OPTIONS=--max-old-space-size=2048 npm run test",
		],
		["a run followed by a second command", "npm run test; echo done"],
		["a run after a cd", "cd sub && npm run test -- a.test.ts"],
		["a run in a shell timeout", "timeout 580 npm run test -- a.test.ts"],
		["a --queue run", "npm run test -- --queue"],
		[
			"a --queue run inside bg-run.sh",
			"scripts/bg-run.sh run q npm run test -- --queue scripts/a.test.ts",
		],
	])("is refused, naming the 15 s timeout: %s", (_, command) => {
		const reason = refusal(command);
		expect(reason).toContain("Re-send the same command with `timeout: 15000`.");
		expect(reason).toContain("not `timeout: 600000`");
	});

	it("is refused where it set no timeout, the harness's default being longer", () => {
		expect(
			run({ command: "npm run test" })?.permissionDecisionReason,
		).toContain("not no `timeout`");
	});

	it.each([
		["already at 15 s", 15_000],
		["shorter than 15 s", 10_000],
	])("is let through %s", (_, timeout) => {
		expect(refusal("npm run test", timeout)).toBeNull();
	});

	it("is let through when run in the background", () => {
		expect(
			run({
				command: "npm run test",
				timeout: 600_000,
				run_in_background: true,
			}),
		).toBeNull();
	});

	it.each([
		"WFC_TEST_TIMEOUT=1 npm run test",
		"env -i WFC_TEST_TIMEOUT=1 npm run test",
	])("is let through under the escape: %s", (command) => {
		expect(refusal(command)).toBeNull();
	});

	it("is refused where env -i drops the escape before the suite (#6854)", () => {
		expect(refusal("WFC_TEST_TIMEOUT=1 env -i npm run test")).not.toBeNull();
	});
});

describe("a command launching no snapshot run, or another suite beside one, keeps its timeout", () => {
	it.each([
		["a --full run", "npm run test -- --full=release"],
		["a bare --full run", "npm run test -- --full"],
		[
			"a --full run inside bg-run.sh",
			"scripts/bg-run.sh run full npm run test -- --full=release",
		],
		["a --full run in the queue", "npm run test -- --full=release --queue"],
		["a --shared run", "npm run test -- --shared"],
		["an --isolated run", "npm run test -- --isolated"],
		["a pytest run", "npm run test:py"],
		["another npm script", "npm run lint"],
		[
			"a command holding a --full run beside a touched one",
			"npm run test; npm run test -- --full=release",
		],
	])("is let through: %s", (_, command) => {
		expect(refusal(command)).toBeNull();
	});

	it("is let through where the repo has no test script", () => {
		fs.writeFileSync(
			path.join(dir, "package.json"),
			JSON.stringify({ scripts: { lint: "biome check ." } }),
		);
		expect(refusal("npm run test")).toBeNull();
	});

	it("is let through where the repo's test script is empty (#6920)", () => {
		fs.writeFileSync(
			path.join(dir, "package.json"),
			JSON.stringify({ scripts: { test: "" } }),
		);
		expect(refusal("npm run test")).toBeNull();
	});

	it("is let through where no folder up from the shell holds a package.json", () => {
		const bare = mkDirOutsideRepo("test-timeout-bare-");
		try {
			expect(refusalFrom(bare, "npm run test")).toBeNull();
		} finally {
			fs.rmSync(bare, { recursive: true, force: true });
		}
	});

	it("is let through, naming the folder, where its package.json is not JSON", () => {
		fs.writeFileSync(path.join(dir, "package.json"), "{");
		const { output, logs } = runWithLogs({
			command: "npm run test",
			timeout: 600_000,
		});
		expect(output?.permissionDecision).toBeUndefined();
		expect(logs).toContain(
			`package.json is not JSON in ${fs.realpathSync(dir)} — no npm script counted as running run-vitest.js`,
		);
	});

	it("is let through where the test script is not the wrapper", () => {
		fs.writeFileSync(
			path.join(dir, "package.json"),
			JSON.stringify({ scripts: { test: "vitest run" } }),
		);
		expect(refusal("npm run test")).toBeNull();
	});
});

describe("a queued command keeps its timeout only where it runs on the live tree (#8402)", () => {
	const queued = "node scripts/queue-run.js --";

	beforeEach(() =>
		fs.writeFileSync(path.join(dir, ".gitignore"), ".claude/tmp/\n"),
	);

	it.each([
		"python3 -m pytest tests/test_a.py",
		"npm run test:py",
		"timeout 600 python3 -m pytest tests/test_a.py > .claude/tmp/out.txt 2>&1",
	])("is asked for 15 s: %s", (command) => {
		expect(refusal(`${queued} ${command}`)).toContain("`timeout: 15000`");
	});

	it.each([
		"python3 -m pytest .claude/tmp/test_probe.py",
		'python3 -m pytest "$T/test_probe.py"',
		"python3 -m pytest $T/test_probe.py",
	])("is let through: %s", (command) => {
		expect(refusal(`${queued} ${command}`)).toBeNull();
	});

	it.each([
		"PYTHONPATH=.claude/tmp/helpers",
		"export PYTHONPATH=.claude/tmp/helpers &&",
		"export NODE_PATH=scripts; export NODE_PATH=.claude/tmp/helpers;",
		"env PYTHONPATH=scripts:.claude/tmp/helpers",
		"NODE_PATH=$T",
	])("reads the path variable before it: %s", (prefix) => {
		const command = `${queued} pytest tests/test_a.py`;
		expect(refusal(`${prefix} ${command}`)).toBeNull();
		expect(refusal(`PYTHONPATH=scripts ${command}`)).toContain("15000");
		expect(refusal(`export PYTHONPATH=scripts; ${command}`)).toContain("15000");
	});

	it("is let through where git cannot judge a path it names", () => {
		fs.symlinkSync("tests", path.join(dir, "linked"));
		expect(refusal(`${queued} pytest linked/test_a.py`)).toBeNull();
	});

	it("reads the first word of a command queued without `--`", () => {
		const bare = "node scripts/queue-run.js";
		expect(refusal(`${bare} .claude/tmp/bin/pytest tests`)).toBeNull();
		expect(refusal(`${bare} pytest tests/test_a.py`)).toContain("15000");
	});

	it("is let through where the runner it names predates the snapshot", () => {
		const command = `${queued} pytest tests/test_a.py`;
		fs.mkdirSync(path.join(dir, "scripts/lib"), { recursive: true });
		fs.writeFileSync(path.join(dir, "scripts/queue-run.js"), "");
		expect(refusal(command)).toBeNull();
		fs.writeFileSync(path.join(dir, "scripts/lib/launch-snapshot.mts"), "");
		expect(refusal(command)).toContain("`timeout: 15000`");
	});

	it.each(["nodejs", "node --no-warnings", "node --import tsx"])(
		"finds the runner and its command behind `%s` (#8534)",
		(launcher) => {
			const viaQueue = `${launcher} scripts/queue-run.js --`;
			const command = `${viaQueue} pytest tests/test_a.py`;
			expect(refusal(command)).toContain("`timeout: 15000`");
			expect(
				refusal(`${viaQueue} pytest .claude/tmp/test_probe.py`),
			).toBeNull();
			fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
			fs.writeFileSync(path.join(dir, "scripts/queue-run.js"), "");
			expect(refusal(command)).toBeNull();
		},
	);

	it("reads the operand from the folder a cd moves to", () => {
		fs.mkdirSync(path.join(dir, ".claude/tmp"), { recursive: true });
		expect(
			refusal(`cd .claude/tmp && ${queued} pytest test_probe.py`),
		).toBeNull();
	});
});

describe("the package.json a run's npm script is read from (#6921)", () => {
	let fixture: string;

	beforeAll(() => {
		fixture = plainRepo.instantiate(mkScratchDir("test-timeout-fixture-"));
	});

	afterAll(() => fs.rmSync(fixture, { recursive: true, force: true }));

	it("is the one a leading cd moves to, from a shell in a repo with no wrapper", () => {
		expect(
			refusalFrom(fixture, `cd ${dir} && npm run test -- a.test.ts`),
		).toContain("Re-send the same command with `timeout: 15000`.");
	});

	it("is the one a leading cd moves to, from a shell in a wrapper tree", () => {
		expect(refusalFrom(dir, `cd ${fixture} && npm run test`)).toBeNull();
	});

	it("is the nearest one up from a subfolder, as npm finds it", () => {
		const sub = path.join(dir, "scripts");
		fs.mkdirSync(sub);
		expect(refusalFrom(sub, "npm run test")).toContain("`timeout: 15000`");
	});

	it("is the call's own where the cd's target is unknown, from a wrapper tree", () => {
		expect(refusalFrom(dir, 'cd "$(mktemp -d)" && npm run test')).toContain(
			"`timeout: 15000`",
		);
	});

	it("is the call's own where the cd's target is unknown, from a repo with no wrapper", () => {
		expect(
			refusalFrom(fixture, 'cd "$(mktemp -d)" && npm run test'),
		).toBeNull();
	});

	it("is any of the folders a conditional cd may leave the run in", () => {
		expect(refusalFrom(dir, `x && cd ${fixture}; npm run test`)).toContain(
			"`timeout: 15000`",
		);
	});

	it("stops at a folder holding node_modules and no package.json, as npm does", () => {
		const sub = path.join(dir, "pkg");
		fs.mkdirSync(path.join(sub, "node_modules"), { recursive: true });
		expect(refusalFrom(sub, "npm run test")).toBeNull();
	});
});

describe("what the refusal says to do once the run moves", () => {
	const reason = (opts: { env?: Record<string, string>; agent?: string }) =>
		run({ command: "npm run test", timeout: 600_000 }, opts)
			?.permissionDecisionReason ?? "";

	it("tells an interactive session to keep working, then end the turn", () => {
		expect(reason({})).toContain("end the turn with NO tool call");
	});

	it("tells a background job to hold the turn on the in-flight wait only for a verdict that chooses its next edit", () => {
		expect(reason({ env: { CLAUDE_JOB_DIR: dir } })).toContain(
			"hold the turn on `node scripts/in-flight-runs.js wait` in the foreground with `timeout: 600000`, and only for a run whose verdict chooses your next edit.",
		);
	});

	it.each([
		["an interactive session", false],
		["a background job", true],
	])(
		"tells %s to keep working, never poll, and run no verify run",
		(_who, job) => {
			const said = reason(job ? { env: { CLAUDE_JOB_DIR: dir } } : {});
			expect(said).toContain(
				"Then keep working on independent work, never polling;",
			);
			expect(said).toContain(
				"A run meant only to verify finished work is not run: push, and the lander's full run is the gate (`rule:push-cadence`).",
			);
		},
	);

	it("tells a subagent to wait inside its turn", () => {
		expect(reason({ agent: "a1" })).toContain("You are a subagent");
	});
});
