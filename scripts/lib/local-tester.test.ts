// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { localTester } from "./local-tester.js";
import {
	BATCH0,
	commit,
	config,
	localTesterSandbox,
	passing,
	recordingExec,
	tmp,
	work,
	write,
} from "./local-tester-testkit.ts";
import type { QueueTester } from "./queue-lander.js";
import { buildRouteTable } from "./route-table-testkit.ts";
import { admitted } from "./suite-slot-fake.ts";
import { LANDER_WORKTREE } from "./worktree-dirs.js";

localTesterSandbox();

it("returns green at a passing sha and red naming the failing file at a failing one", async () => {
	write("b.check.js", "throw new Error('no')");
	const failing = commit("failing");
	const { admit } = admitted();
	const tester = localTester({ root: work, admit, exec: recordingExec().exec });

	expect(await tester.verdict(BATCH0, passing)).toEqual({ kind: "green" });
	expect(await tester.verdict(BATCH0, failing)).toEqual({
		kind: "red",
		files: ["b.check.js"],
		failures: [{ file: "b.check.js", test: "it fails" }],
	});
	expect(await tester.verdict(BATCH0, passing)).toEqual({ kind: "green" });
});

it("answers the queue lander's tester: the whole suite or named files at a sha, unknown where it cannot test (#4458)", async () => {
	write("b.check.js", "throw new Error('no')");
	const failing = commit("failing");
	const tester: QueueTester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, passing)).toEqual({ kind: "green" });
	expect(await tester.verdict(BATCH0, failing, [])).toMatchObject({
		kind: "red",
		files: ["b.check.js"],
	});
	expect(await tester.verdict(BATCH0, failing, ["a.check.js"])).toEqual({
		kind: "green",
	});
	expect(await tester.verdict(BATCH0, "0".repeat(40))).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/^checkout failed: /),
	});
});

it("judges a named file the sha lacks green, running only the ones it holds (#4347)", async () => {
	write("b.check.js", "throw new Error('no')");
	commit("adds a red file");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});
	expect(await tester.verdict(BATCH0, passing, ["b.check.js"])).toEqual({
		kind: "green",
	});
	expect(
		await tester.verdict(BATCH0, passing, ["a.check.js", "b.check.js"]),
	).toEqual({
		kind: "green",
	});
});

it("tests the sha, never the shared tree's unsaved edits", async () => {
	write("a.check.js", "throw new Error('unsaved')");
	const { admit } = admitted();
	const tester = localTester({ root: work, admit, exec: recordingExec().exec });

	expect(await tester.verdict(BATCH0, passing)).toEqual({ kind: "green" });
});

const probeVerdict = (names: string[]) => {
	const set = names.map((n) => `e.${n}`).join(" || ");
	config({
		commands: {
			test: `node -e 'const e = process.env; process.exit(${set} ? 1 : 0)'`,
		},
	});
	const probing = commit("probes the env");
	for (const n of names) vi.stubEnv(n, work);
	return localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	}).verdict(BATCH0, probing);
};

it("runs the suite rooted by its directory alone, as CI does (#2410, #2476)", async () => {
	expect(
		await probeVerdict([
			"CLAUDE_PROJECT_DIR",
			"CLAUDE_PLUGIN_ROOT",
			"WFC_REPO_ROOT",
			"WFC_DISPATCH_ROOT",
		]),
	).toEqual({ kind: "green" });
});

it("hands the suite a variable it does not strip, so the env probe can fail", async () => {
	expect(await probeVerdict(["WFC_PROBE_KEPT"])).toMatchObject({
		kind: "unknown",
	});
});

it("marks the suite it spawns as the lander's run (#4757)", async () => {
	config({
		commands: {
			test: `node -e 'process.exit(process.env.WFC_LANDER_RUN === "1" ? 0 : 1)'`,
		},
	});
	const probing = commit("probes the lander mark");
	vi.stubEnv("WFC_LANDER_RUN", undefined);
	expect(
		await localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
		}).verdict(BATCH0, probing),
	).toEqual({ kind: "green" });
});

it("returns unknown, never green, where it cannot check out, install or start", async () => {
	const { admit } = admitted();
	const tester = localTester({ root: work, admit, exec: recordingExec().exec });
	expect(await tester.verdict(BATCH0, "0".repeat(40))).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/^checkout failed/),
	});

	write("package-lock.json", "{}");
	const locked = commit("locked");
	const broken = localTester({
		root: work,
		admit,
		exec: (bin, args, cwd) => {
			if (args[0] === "ci") throw new Error("npm ci exploded");
			execFileSync(bin, args, { cwd, stdio: "ignore" });
		},
	});
	expect(await broken.verdict(BATCH0, locked)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/^install failed: .*npm ci exploded/),
	});

	config({ commands: { test: "./no-such-runner" } });
	const unstartable = commit("unstartable");
	expect(await tester.verdict(BATCH0, unstartable)).toEqual({
		kind: "unknown",
		reason: "./no-such-runner exited 127 naming no failing file in the tree",
	});

	config({ commands: { test: "exit 1" } });
	const crashing = commit("crashing");
	expect(await tester.verdict(BATCH0, crashing)).toEqual({
		kind: "unknown",
		reason: "exit 1 exited 1 naming no failing file in the tree",
	});
});

it("returns green where the sha declares no suite, taking no slot (#2412)", async () => {
	const { log, admit } = admitted();
	const tester = localTester({ root: work, admit, exec: recordingExec().exec });
	config({ commands: {} });
	expect(await tester.verdict(BATCH0, commit("undeclared"))).toEqual({
		kind: "green",
	});
	expect(log).toEqual([]);
});

it("runs the Python suite alone where it is routed and no test command is declared (#2412)", async () => {
	const pytest = path.join(tmp, "fake-pytest.js");
	const ran = path.join(tmp, "pytest-argv");
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	write("test_a.py", "");
	write("docs/code-standards.md", buildRouteTable({ "**/test_*.py": "test" }));
	config({ commands: {} });
	const routed = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		pytest,
	});
	expect(await routed.verdict(BATCH0, commit("python only"))).toEqual({
		kind: "green",
	});
	expect(fs.readFileSync(ran, "utf8")).toBe("--full\n");
});

it("beats between a group's checkout and its install, so the lander's heartbeat waits on one bounded call (#5644)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("package-lock.json", '{"v":1}');
	write("plugin/package-lock.json", '{"plugin":1}');
	const locked = commit("lock v1");
	const order: string[] = [];
	const { exec } = recordingExec();
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: (bin: string, args: string[], cwd: string) => {
			order.push(args[0] === "ci" ? "install" : "git");
			exec(bin, args, cwd);
		},
		beat: () => order.push("beat"),
	});

	await tester.verdict(BATCH0, locked);
	const install = order.indexOf("install");
	expect(install).toBeGreaterThan(0);
	expect(order[install - 1]).toBe("beat");
	expect(order.slice(0, install - 1)).toContain("git");
	const second = order.indexOf("install", install + 1);
	expect(second).toBeGreaterThan(install);
	expect(order[second - 1]).toBe("beat");
});

it("runs the declared full_test over test, and the Python suite only where the config routes Python tests", async () => {
	const pytest = path.join(tmp, "fake-pytest.js");
	const ran = path.join(tmp, "pytest-ran");
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync(${JSON.stringify(ran)}, "ran\\n");`,
	);
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		pytest,
	});

	expect(await tester.verdict(BATCH0, passing)).toEqual({ kind: "green" });
	expect(fs.existsSync(ran)).toBe(false);

	write("test_a.py", "");
	write(
		"docs/code-standards.md",
		buildRouteTable({ "**/test_*.py": "test", "**/*.py": "program" }),
	);
	config({
		commands: { test: "exit 1", full_test: "node run.js" },
	});
	const routed = commit("routes python");
	expect(await tester.verdict(BATCH0, routed)).toEqual({ kind: "green" });
	expect(fs.readFileSync(ran, "utf8")).toBe("ran\n");
});

it("runs the Python suite from a plugin path with a space in it", async () => {
	const pytest = path.join(tmp, "a plugin", "fake-pytest.js");
	const ran = path.join(tmp, "pytest-ran");
	fs.mkdirSync(path.dirname(pytest));
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync(${JSON.stringify(ran)}, "ran\\n");`,
	);
	write("test_a.py", "");
	write("docs/code-standards.md", buildRouteTable({ "**/test_*.py": "test" }));
	config({
		commands: { test: "true" },
	});
	const routed = commit("routes python");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		pytest,
	});
	expect(await tester.verdict(BATCH0, routed)).toEqual({ kind: "green" });
	expect(fs.readFileSync(ran, "utf8")).toBe("ran\n");
});

it("asks the Python runner for the whole suite (#3508)", async () => {
	const pytest = path.join(tmp, "fake-pytest.js");
	const ran = path.join(tmp, "pytest-argv");
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	write("test_a.py", "");
	write("docs/code-standards.md", buildRouteTable({ "**/test_*.py": "test" }));
	config({
		commands: { test: "true" },
	});
	const routed = commit("routes python");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		pytest,
	});
	expect(await tester.verdict(BATCH0, routed)).toEqual({ kind: "green" });
	expect(fs.readFileSync(ran, "utf8")).toBe("--full\n");
});

it("rebuilds its worktree where it went during the gate wait, and still reaches a verdict (#4421)", async () => {
	write("b.check.js", "throw new Error('no')");
	const failing = commit("failing");
	const { admit } = admitted();
	const tester = localTester({
		root: work,
		admit: () => {
			fs.rmSync(path.join(work, LANDER_WORKTREE), {
				recursive: true,
				force: true,
			});
			return admit();
		},
		exec: recordingExec().exec,
	});
	expect(await tester.verdict(BATCH0, passing)).toEqual({ kind: "green" });
	expect(await tester.verdict(BATCH0, failing)).toMatchObject({
		kind: "red",
		files: ["b.check.js"],
	});
});

it("gives no verdict where the route table at the sha has a row it cannot read", async () => {
	write("docs/code-standards.md", `${buildRouteTable({})}| a.py | test |\n`);
	config({ commands: { test: "true" } });
	const unread = commit("unread row");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});
	expect(await tester.verdict(BATCH0, unread)).toMatchObject({
		kind: "unknown",
		reason: expect.stringContaining("docs/code-standards.md:5"),
	});
});
