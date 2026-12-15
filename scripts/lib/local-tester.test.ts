// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { readWholeRuns } from "./lander-run-record.js";
import { chargeMb as launchChargeMb } from "./launch-charge.js";
import { localTester, readLiveLanders } from "./local-tester.js";
import { markersDir } from "./marker-root.js";
import { writePsStub } from "./ps-stub.js";
import type { QueueTester } from "./queue-lander.js";
import { shellQuote } from "./sh-quote.mts";
import { EARLYOOM_FLOOR_MB, rungMb } from "./suite-ladder.js";
import { queueSeat } from "./suite-queue.js";
import { suiteSlot } from "./suite-slot.js";
import { admitted } from "./suite-slot-fake.ts";
import { LANDER_WORKTREE } from "./worktree-dirs.js";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

const BATCH0 = { kind: "batch", slot: 0 } as const;

const PART_WEIGHT = { resolvedFiles: 2, wholeSlot: false };
const WHOLE = { chargeMb: launchChargeMb({ kind: "lander", files: [] }) };

let tmp: string;
let work: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const RUNNER = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
let red = false;
for (const f of process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(".").filter((n) => n.endsWith(".check.js"))) {
	try { execFileSync("node", [f], { stdio: "ignore" }); console.log(" ✓ " + f); }
	catch { red = true; console.log(" FAIL  " + f + " > it fails"); }
}
process.exit(red ? 1 : 0);
`;

const write = (rel: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
	fs.writeFileSync(path.join(work, rel), text);
};

const config = (extra: object = {}) =>
	write(
		".claude/workflow-core.json",
		JSON.stringify({
			contract: 1,
			commands: { test: "node run.js" },
			...extra,
		}),
	);

const commit = (message: string) => {
	git(work, "add", "-A");
	git(
		work,
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"commit",
		"-qm",
		message,
	);
	return git(work, "rev-parse", "HEAD");
};

const recordingExec = () => {
	const installs: { bin: string; cwd: string; args: string[] }[] = [];
	return {
		installs,
		exec: (bin: string, args: string[], cwd: string) => {
			if (args[0] === "ci") {
				installs.push({ bin, cwd, args });
				fs.mkdirSync(path.join(cwd, "node_modules"), { recursive: true });
				return;
			}
			execFileSync(bin, args, { cwd, stdio: "ignore" });
		},
	};
};

let passing: string;

const atRoot = (root: string) => {
	tmp = root;
	remote = path.join(tmp, "remote.git");
	work = path.join(tmp, "work");
};

const seeded = defineTemplate((dir) => {
	atRoot(dir);
	git(tmp, "init", "-q", "--bare", "-b", "main", remote);
	git(tmp, "clone", "-q", remote, work);
	write("run.js", RUNNER);
	write("a.check.js", "");
	write(".gitignore", ".claude/worktrees/\n.claude/tmp/\nnode_modules/\n");
	config();
	commit("passing");
});

beforeEach(() => {
	atRoot(
		seeded.instantiate(fs.mkdtempSync(path.join(os.tmpdir(), "local-tester-"))),
	);
	passing = git(work, "rev-parse", "HEAD");
});

afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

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
	config({ commands: {}, pythonRoutes: { "**/test_*.py": "test" } });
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

it("installs once per lockfile through WFC_NPM, again only when it changes", async () => {
	const stub = path.join(tmp, "stub-npm");
	vi.stubEnv("WFC_NPM", stub);
	write("package-lock.json", '{"v":1}');
	const first = commit("lock v1");
	write("c.check.js", "");
	const sameLock = commit("same lock");
	write("package-lock.json", '{"v":2}');
	const changed = commit("lock v2");
	const { installs, exec } = recordingExec();
	const npm = () => installs.map((i) => i.bin);
	const tester = localTester({ root: work, admit: admitted().admit, exec });

	await tester.verdict(BATCH0, first);
	expect(npm()).toEqual([stub]);
	await tester.verdict(BATCH0, sameLock);
	expect(npm()).toEqual([stub]);
	await tester.verdict(BATCH0, changed);
	expect(npm()).toEqual([stub, stub]);
});

it("installs each tracked nested lockfile in its own directory, scripts off, before the test command runs (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("package-lock.json", '{"root":1}');
	write("plugin/package-lock.json", '{"plugin":1}');
	write(
		"a.check.js",
		`if (!require("node:fs").existsSync("plugin/node_modules")) throw new Error("no plugin install");`,
	);
	const nested = commit("nested lock");
	const { installs, exec } = recordingExec();
	const tester = localTester({ root: work, admit: admitted().admit, exec });

	expect(await tester.verdict(BATCH0, nested)).toEqual({ kind: "green" });
	const dirs = installs.map((i) => path.relative(work, i.cwd));
	expect(dirs).toEqual([LANDER_WORKTREE, path.join(LANDER_WORKTREE, "plugin")]);
	expect(installs[0]?.args).not.toContain("--ignore-scripts");
	expect(installs[1]?.args).toContain("--ignore-scripts");
});

it("stamps each lockfile's directory apart, so only the changed one reinstalls (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("package-lock.json", '{"root":1}');
	write("plugin/package-lock.json", '{"plugin":1}');
	const first = commit("both locks");
	write("c.check.js", "");
	const sameLocks = commit("same locks");
	write("plugin/package-lock.json", '{"plugin":2}');
	const pluginChanged = commit("plugin lock v2");
	const { installs, exec } = recordingExec();
	const tester = localTester({ root: work, admit: admitted().admit, exec });
	const plugin = () =>
		installs.filter((i) => path.basename(i.cwd) === "plugin").length;

	await tester.verdict(BATCH0, first);
	expect([installs.length, plugin()]).toEqual([2, 1]);
	await tester.verdict(BATCH0, sameLocks);
	expect([installs.length, plugin()]).toEqual([2, 1]);
	await tester.verdict(BATCH0, pluginChanged);
	expect([installs.length, plugin()]).toEqual([3, 2]);
});

it("gives install failed where a nested directory's install fails, and stamps one whose install made no node_modules (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("plugin/package-lock.json", '{"plugin":1}');
	write("empty/package-lock.json", '{"empty":1}');
	const locked = commit("nested locks");
	const ran: string[] = [];
	const exec = (bin: string, args: string[], cwd: string) => {
		if (args[0] !== "ci") {
			execFileSync(bin, args, { cwd, stdio: "ignore" });
			return;
		}
		ran.push(path.basename(cwd));
		if (path.basename(cwd) === "plugin") throw new Error("plugin ci exploded");
	};
	const tester = localTester({ root: work, admit: admitted().admit, exec });

	expect(await tester.verdict(BATCH0, locked)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/^install failed: .*plugin ci exploded/),
	});
	expect(ran).toEqual(["empty", "plugin"]);
	await tester.verdict(BATCH0, locked);
	expect(ran).toEqual(["empty", "plugin", "plugin"]);
});

it("installs no lockfile git does not track, such as one inside a node_modules (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("plugin/package-lock.json", '{"plugin":1}');
	const tracked = commit("plugin lock");
	const { installs, exec } = recordingExec();
	const tester = localTester({ root: work, admit: admitted().admit, exec });
	const lander = path.join(work, LANDER_WORKTREE);
	await tester.verdict(BATCH0, tracked);
	fs.mkdirSync(path.join(lander, "node_modules", "dep"), { recursive: true });
	fs.writeFileSync(
		path.join(lander, "node_modules", "dep", "package-lock.json"),
		"{}",
	);
	fs.mkdirSync(path.join(lander, "stray"), { recursive: true });
	fs.writeFileSync(path.join(lander, "stray", "package-lock.json"), "{}");

	installs.length = 0;
	write("c.check.js", "");
	await tester.verdict(BATCH0, commit("again"));
	expect(installs).toEqual([]);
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

	config({
		commands: { test: "exit 1", full_test: "node run.js" },
		pythonRoutes: { "**/test_*.py": "test", "**/*.py": "program" },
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
	config({
		commands: { test: "true" },
		pythonRoutes: { "**/test_*.py": "test" },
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
	config({
		commands: { test: "true" },
		pythonRoutes: { "**/test_*.py": "test" },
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

it("holds one slot for the run and releases it, and never runs past a shut gate", async () => {
	const { log, admit } = admitted();
	await localTester({ root: work, admit, exec: recordingExec().exec }).verdict(
		BATCH0,
		passing,
	);
	expect(log[0]).toBe("hold");
	expect(log.at(-1)).toBe("release");
	expect(log.filter((l) => l === "release")).toHaveLength(1);

	const ran = path.join(tmp, "ran");
	config({ commands: { test: `touch ${shellQuote(ran)}` } });
	const touching = commit("touching");
	const shut = await localTester({
		root: work,
		admit: () =>
			suiteSlot({
				...WHOLE,
				gate: () => ({ limb: "count" }),
				memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
				timeoutMs: 30,
				pollMs: 10,
				queueDir: tmp,
			}),
		exec: recordingExec().exec,
	}).verdict(BATCH0, touching);
	expect(shut).toEqual({
		kind: "unknown",
		reason: expect.stringMatching(/^no suite slot/),
		transient: true,
	});
	expect(fs.existsSync(ran)).toBe(false);
	expect(
		fs.readdirSync(tmp).filter((f) => f.startsWith("wfc-suite-queue-")),
	).toEqual([]);
});

it("admits only with the gate open, its turn come and the memory there", async () => {
	const open = {
		...WHOLE,
		gate: () => null,
		queueDir: tmp,
		timeoutMs: 30,
		pollMs: 10,
	};
	expect(
		await suiteSlot({ ...open, memory: () => ({ ok: true, mb: 0 }) }),
	).toMatchObject({ ok: false });
	expect(
		await suiteSlot({ ...open, memory: () => ({ ok: false, error: "gone" }) }),
	).toMatchObject({
		ok: false,
		reason: expect.stringContaining("memory unread: gone"),
	});

	const slot = await suiteSlot({
		...open,
		memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
	});
	expect(slot.ok).toBe(true);
	const readMarkers = () =>
		fs.readdirSync(tmp).filter((f) => f.startsWith("wfc-suite-queue-"));
	expect(readMarkers()).toHaveLength(1);
	if (slot.ok) slot.release();
	expect(readMarkers()).toEqual([]);
});

it("refuses at the ceiling on the limb the guard named, never running anyway (#2542, #2714)", async () => {
	const slotAndStderr = async (
		denial: { limb: "count" } | { limb: "memory"; mb: number; rungMb: number },
	) => {
		const lines: string[] = [];
		const stderr = vi
			.spyOn(process.stderr, "write")
			.mockImplementation((s: string | Uint8Array) => {
				lines.push(String(s));
				return true;
			});
		try {
			const slot = await suiteSlot({
				...WHOLE,
				gate: () => denial,
				memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
				timeoutMs: 30,
				pollMs: 10,
				queueDir: tmp,
			});
			return { slot, text: lines.join("") };
		} finally {
			stderr.mockRestore();
		}
	};

	const count = await slotAndStderr({ limb: "count" });
	expect(count.slot.ok).toBe(false);
	expect(count.text).not.toMatch(/running anyway/);
	expect(count.text).toMatch(
		/lander: gate still denies on its count cap after \d+s, the queue's \d+-minute wait bound — refused, not run/,
	);

	const memory = await slotAndStderr({ limb: "memory", mb: 900, rungMb: 3250 });
	expect(memory.slot.ok).toBe(false);
	expect(memory.text).toMatch(/lander: gate still denies on memory/);
});

it("clamps a charge past MemTotal to what the machine can supply, and says so on refusal", async () => {
	const lines: string[] = [];
	const stderr = vi
		.spyOn(process.stderr, "write")
		.mockImplementation((s: string | Uint8Array) => {
			lines.push(String(s));
			return true;
		});
	const ceiling = 9930 - EARLYOOM_FLOOR_MB;
	const ladder = rungMb(12_000);
	const past = {
		chargeMb: 12_000,
		gate: () => null,
		totalMb: () => 9930,
		queueDir: tmp,
		timeoutMs: 30,
		pollMs: 10,
	};
	try {
		const short = await suiteSlot({
			...past,
			memory: () => ({ ok: true, mb: ceiling - 1 }),
		});
		expect(short).toMatchObject({
			ok: false,
			memoryShut: true,
			reason: expect.stringContaining(
				`${ceiling - 1} MB available against ${ceiling} MB (clamped from ~${ladder} MB, out of the machine's reach`,
			),
		});
		expect(lines.join("")).toContain(
			`against the ~${ceiling} MB rung (clamped from ~${ladder} MB, out of the machine's reach`,
		);
		const slot = await suiteSlot({
			...past,
			memory: () => ({ ok: true, mb: ceiling }),
		});
		expect(slot.ok).toBe(true);
		if (slot.ok) slot.release();
	} finally {
		stderr.mockRestore();
	}
});

it("yields to a waiter whose turn came true on the same poll, launching only once it spawns (#2650)", async () => {
	const rival = path.join(tmp, `wfc-suite-queue-${process.ppid}.json`);
	const stamp = (fields: object) =>
		fs.writeFileSync(
			rival,
			JSON.stringify({
				...JSON.parse(fs.readFileSync(rival, "utf8")),
				...fields,
			}),
		);
	const readdir = fs.readdirSync;
	let reads = 0;
	const spy = vi.spyOn(fs, "readdirSync").mockImplementation(((
		dir: fs.PathLike,
		...rest: unknown[]
	) => {
		if (dir === tmp) {
			reads += 1;
			if (reads === 1)
				queueSeat({
					queue: {
						queueDir: tmp,
						pid: process.ppid,
						clock: () => Date.now() + 1,
					},
					join: { weight: PART_WEIGHT },
				});
			if (reads === 2) {
				stamp({ admitted: true });
				setTimeout(() => stamp({ spawned: true }), 50);
			}
		}
		return (readdir as (...a: unknown[]) => unknown)(dir, ...rest);
	}) as typeof fs.readdirSync);
	const lines: string[] = [];
	const stderr = vi
		.spyOn(process.stderr, "write")
		.mockImplementation((s: string | Uint8Array) => {
			lines.push(String(s));
			return true;
		});
	try {
		const slot = await suiteSlot({
			...WHOLE,
			gate: () => null,
			queueDir: tmp,
			pollMs: 10,
			memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
		});
		expect(slot.ok).toBe(true);
		expect(JSON.parse(fs.readFileSync(rival, "utf8")).spawned).toBe(true);
		expect(lines.join("")).toMatch(/lander: another launch was admitted/);
		if (slot.ok) slot.release();
	} finally {
		spy.mockRestore();
		stderr.mockRestore();
	}
});

it("shows session admission the held slot as a lander (#2416)", async () => {
	const slot = await suiteSlot({
		...WHOLE,
		gate: () => null,
		queueDir: tmp,
		memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
	});
	expect(readLiveLanders({ queueDir: tmp }).live).toEqual([
		{ pid: process.pid, ...WHOLE },
	]);
	if (slot.ok) slot.release();
	expect(readLiveLanders({ queueDir: tmp })).toEqual({
		live: [],
		unread: null,
	});
});

it("holds a lander marker whose charge is not a number a whole run's (#3323)", () => {
	const seat = queueSeat({
		queue: { queueDir: tmp, pid: process.pid },
		join: { role: "lander" },
	});
	expect(readLiveLanders({ queueDir: tmp }).live).toEqual([
		{ pid: process.pid, ...WHOLE },
	]);
	seat.leave();
});

it("holds a whole run's charge, and says why, where the queue will not read (#5301)", () => {
	fs.chmodSync(tmp, 0o000);
	try {
		expect(readLiveLanders({ queueDir: tmp })).toEqual({
			live: [],
			unread: {
				why: expect.stringMatching(/suite queue .* would not read \(EACCES/),
				chargeMb: WHOLE.chargeMb,
			},
		});
	} finally {
		fs.chmodSync(tmp, 0o755);
	}
});

it("charges a whole suite, a named-file rerun and one past six files as lander runs of those files on the marker, a named run under a whole one (#3323, #3973)", async () => {
	const charged: (number | undefined)[] = [];
	const tester = localTester({
		root: work,
		admit: async (charge) => {
			const slot = await suiteSlot({
				...charge,
				gate: () => null,
				queueDir: tmp,
				memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
			});
			charged.push(readLiveLanders({ queueDir: tmp }).live[0]?.chargeMb);
			return slot;
		},
		exec: recordingExec().exec,
	});
	const seven = Array.from({ length: 7 }, (_, i) => `${i}.check.js`);
	for (const f of seven) write(f, "");
	const many = commit("seven files");
	await tester.verdict(BATCH0, passing);
	await tester.verdict(BATCH0, passing, ["a.check.js"]);
	await tester.verdict(BATCH0, many, seven);
	expect(charged).toEqual([
		launchChargeMb({ kind: "lander", files: [] }),
		launchChargeMb({ kind: "lander", files: ["a.check.js"] }),
		launchChargeMb({ kind: "lander", files: seven }),
	]);
	expect(charged[1]).toBeLessThan(Number(charged[0]));
});

describe("a whole run's charge from the repo's run record (#5705)", () => {
	const ledger = () => path.join(markersDir(work), ".lander-runs.jsonl");
	const buildRun = (peakMb: number, extra: object = {}) => ({
		kind: "whole",
		verdict: "green",
		tester: "local",
		peakMb,
		...extra,
	});
	const writeLedger = (rows: object[]) =>
		fs.writeFileSync(ledger(), rows.map((r) => JSON.stringify(r)).join("\n"));
	const chargedOnce = async (files: string[] = []) => {
		const charged: number[] = [];
		const stderr = spyStderr();
		try {
			await localTester({
				root: work,
				admit: async (slot) => {
					charged.push(slot.chargeMb);
					return admitted().admit();
				},
				exec: recordingExec().exec,
			}).verdict(BATCH0, passing, files);
			return {
				charged,
				said: stderr.mock.calls.map(([text]) => text).join(""),
			};
		} finally {
			restoreStderr();
		}
	};

	it("charges the highest of the last 20 measured local whole runs, a line without a tester among them, skipping Actions, named, unjudged and unmeasured ones", async () => {
		writeLedger([
			...Array.from({ length: 5 }, () => buildRun(5000)),
			...Array.from({ length: 19 }, (_, i) => buildRun(400 + i)),
			buildRun(9000, { tester: "actions" }),
			buildRun(8000, { kind: "named" }),
			buildRun(7000, { verdict: "unknown" }),
			buildRun(0),
			buildRun(650, { verdict: "red", tester: undefined }),
		]);
		const { charged, said } = await chargedOnce();
		expect(charged).toEqual([650]);
		expect(said).not.toContain("not this repo's peak");
	});

	it("charges a named run its own figure, not the record's peak", async () => {
		writeLedger(Array.from({ length: 20 }, () => buildRun(3500)));
		expect((await chargedOnce(["a.check.js"])).charged).toEqual([
			launchChargeMb({ kind: "lander", files: ["a.check.js"] }),
		]);
	});

	it("keeps the default whole charge, and says why, under ten measured runs", async () => {
		writeLedger(Array.from({ length: 9 }, () => buildRun(300)));
		const { charged, said } = await chargedOnce();
		expect(charged).toEqual([WHOLE.chargeMb]);
		expect(said).toContain(
			`lander: charged ${WHOLE.chargeMb} MB, not this repo's peak: 9 measured local whole runs`,
		);
	});

	it("keeps the default whole charge, and says why, where the record will not read", async () => {
		fs.mkdirSync(ledger(), { recursive: true });
		const { charged, said } = await chargedOnce();
		expect(charged).toEqual([WHOLE.chargeMb]);
		expect(said).toMatch(
			/not this repo's peak: the run record .* would not read \(EISDIR/,
		);
	});
});

it("opens the gate's memory rung at a whole suite's and a named-file rerun's charge (#3323, #3973)", async () => {
	const at = (mb: number, chargeMb: number) =>
		suiteSlot({
			chargeMb,
			gate: () => null,
			queueDir: tmp,
			timeoutMs: 30,
			pollMs: 10,
			memory: () => ({ ok: true, mb }),
		});
	const release = (slot: Awaited<ReturnType<typeof suiteSlot>>) => {
		if (slot.ok) slot.release();
		return slot.ok;
	};
	for (const files of [[], ["a.check.js"]]) {
		const charge = launchChargeMb({ kind: "lander", files });
		const rung = rungMb(charge);
		expect(await at(rung - 1, charge)).toMatchObject({
			ok: false,
			reason: expect.stringContaining(
				`${rung - 1} MB available against ${rung} MB`,
			),
		});
		expect(release(await at(rung, charge))).toBe(true);
	}
});

it("appends each run's kind, file count, tree-PSS peak, tester and suite seconds to the lander run record (#3323, #5524)", async () => {
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		treePss: () => 700 * 1024,
	});
	await tester.verdict(BATCH0, passing);
	await tester.verdict(BATCH0, passing, ["a.check.js"]);
	const record = fs
		.readFileSync(
			path.join(work, ".claude", "tmp", "markers", ".lander-runs.jsonl"),
			"utf8",
		)
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
	expect(record).toMatchObject([
		{ sha: passing, kind: "whole", files: 0, shards: 1, peakMb: 700 },
		{ sha: passing, kind: "named", files: 1, shards: 1, peakMb: 700 },
	]);
	for (const line of record) {
		expect(line.tester).toBe("local");
		expect(line.suiteSeconds).toBe(line.samples * 2);
	}
});

it("reads the record's judged whole runs newest first, a line without a tester the local one's at its samples' span (#5524)", () => {
	const file = path.join(markersDir(work), ".lander-runs.jsonl");
	fs.writeFileSync(
		file,
		[
			{ kind: "whole", verdict: "red", samples: 30 },
			{ kind: "named", verdict: "green", samples: 400 },
			{ kind: "whole", verdict: "unknown", samples: 7 },
			{ kind: "whole", verdict: "green", tester: "actions", suiteSeconds: 500 },
			{
				kind: "whole",
				verdict: "green",
				tester: "local",
				samples: 1,
				suiteSeconds: 90,
			},
		]
			.map((l) => JSON.stringify(l))
			.join("\n"),
	);
	expect(readWholeRuns(work)).toEqual([
		{ tester: "local", suiteSeconds: 90 },
		{ tester: "actions", suiteSeconds: 500 },
		{ tester: "local", suiteSeconds: 60 },
	]);
});

it("names the failing files vitest and pytest print", async () => {
	const lines = [
		" \u001b[31mFAIL\u001b[39m  scripts/a.test.ts > suite > it",
		" FAIL  scripts/a.test.ts > suite > other",
		" FAIL  scripts/b.test.ts [ scripts/b.test.ts ]",
		" ✓ scripts/c.test.ts (3 tests)",
		"FAILED scripts/test_d.py::test_x - AssertionError",
		"ERROR scripts/test_e.py - ImportError",
	];
	write(
		"fail.js",
		`console.log(${JSON.stringify(lines.join("\n"))}); process.exit(1);`,
	);
	for (const f of [
		"scripts/a.test.ts",
		"scripts/b.test.ts",
		"scripts/test_d.py",
		"scripts/test_e.py",
	])
		write(f, "");
	config({ commands: { test: "node fail.js" } });
	const printing = commit("printing");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, printing)).toEqual({
		kind: "red",
		files: [
			"scripts/a.test.ts",
			"scripts/b.test.ts",
			"scripts/test_d.py",
			"scripts/test_e.py",
		],
		failures: [
			{ file: "scripts/a.test.ts", test: "suite > it" },
			{ file: "scripts/a.test.ts", test: "suite > other" },
			{ file: "scripts/b.test.ts", test: "[ scripts/b.test.ts ]" },
			{
				file: "scripts/test_d.py",
				test: "test_x",
				message: "AssertionError",
				signature: expect.any(String),
			},
		],
	});
});

it("names only failing files the tree holds, a test's printed fixture output naming none (#2410)", async () => {
	const printed = (names: string[]) =>
		`console.log(${JSON.stringify(names.map((n) => ` FAIL  ${n} > it`).join("\n"))}); process.exit(1);`;
	write("scripts/real.test.ts", "");
	write(
		"fail.js",
		printed(["scripts/real.test.ts", "scripts/fixture.test.ts"]),
	);
	config({ commands: { test: "node fail.js" } });
	const mixed = commit("mixed");
	write("fail.js", printed(["scripts/fixture.test.ts"]));
	const phantom = commit("phantom");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, mixed)).toEqual({
		kind: "red",
		files: ["scripts/real.test.ts"],
		failures: [{ file: "scripts/real.test.ts", test: "it" }],
	});
	expect(await tester.verdict(BATCH0, phantom)).toEqual({
		kind: "unknown",
		reason: "node fail.js exited 1 naming no failing file in the tree",
	});
});

it("gives no verdict on a red whose named failures fall short of pytest's count, and a red naming its files where they meet it (#7904)", async () => {
	write("tests/test_log.py", "");
	const printed = (count: number) =>
		`console.log(${JSON.stringify(["FAILED tests/test_log.py::test_bm", `${count} failed, 9 passed in 1.00s`].join("\n"))}); process.exit(1);`;
	config({ commands: { test: "node fail.js" } });
	write("fail.js", printed(2));
	const short = commit("short");
	write("fail.js", printed(1));
	const whole = commit("whole");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, short)).toEqual({
		kind: "unknown",
		reason: "node fail.js exited 1 reporting 2 failures but naming 1",
	});
	expect(await tester.verdict(BATCH0, whole)).toMatchObject({
		kind: "red",
		files: ["tests/test_log.py"],
	});
});

it("marks the verdict proof failed on a red naming no failing file, and leaves it on a red naming one (#5294)", async () => {
	const record = path.join(
		work,
		".claude",
		"tmp",
		"markers",
		"verdict-proof.json",
	);
	const seed = () => {
		fs.mkdirSync(path.dirname(record), { recursive: true });
		fs.writeFileSync(
			record,
			JSON.stringify({ k: { verdict: "pass", at: "" } }),
		);
	};
	const verdict = () => JSON.parse(fs.readFileSync(record, "utf8")).k.verdict;
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});
	write("b.check.js", "throw new Error('red')");
	const named = commit("named");
	seed();
	expect((await tester.verdict(BATCH0, named)).kind).toBe("red");
	expect(verdict()).toBe("pass");
	config({ commands: { test: "exit 1" } });
	const nameless = commit("nameless");
	seed();
	expect((await tester.verdict(BATCH0, nameless)).kind).toBe("unknown");
	expect(verdict()).toBe("fail");
});

describe("a pytest red with a failing subtest beside a flaky failure (#7904)", () => {
	const pytestRed = (summary: string) =>
		`console.log(${JSON.stringify(
			[
				"=========================== short test summary info ============================",
				"FAILED tests/test_what_to_log.py::test_logs - assert False",
				"SUBFAILED(file='guides/suspect-distributions.html') tests/test_tokens.py::TestTokens::test_dark_only - AssertionError: light",
				summary,
			].join("\n"),
		)}); process.exit(1);`;
	const tester = () =>
		localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
		});
	const atRed = (summary: string) => {
		write("tests/test_what_to_log.py", "");
		write("tests/test_tokens.py", "");
		write("py.js", pytestRed(summary));
		config({ commands: { test: "node py.js" } });
		return commit("pytest red");
	};

	it("names the subtest's file, so a re-test of the named files covers it", async () => {
		expect(
			await tester().verdict(BATCH0, atRed("2 failed, 9 passed in 1.00s")),
		).toMatchObject({
			kind: "red",
			files: ["tests/test_what_to_log.py", "tests/test_tokens.py"],
		});
	});
});

it.each([
	["refused before it ran", 75, "exited 75, refused before the suite ran"],
	["ended on a signal", 137, "ended on signal 9 (exit 137)"],
])(
	"leaves the verdict proof standing where the suite %s, where #5294's nameless red marks it failed (#5983)",
	async (_how, exit, why) => {
		const record = path.join(
			work,
			".claude",
			"tmp",
			"markers",
			"verdict-proof.json",
		);
		fs.mkdirSync(path.dirname(record), { recursive: true });
		fs.writeFileSync(
			record,
			JSON.stringify({ k: { verdict: "pass", at: "" } }),
		);
		const tester = localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
		});
		config({ commands: { test: `exit ${exit}` } });
		expect(await tester.verdict(BATCH0, commit(`no-verdict-${exit}`))).toEqual({
			kind: "unknown",
			reason: `exit ${exit} ${why}`,
		});
		expect(JSON.parse(fs.readFileSync(record, "utf8")).k.verdict).toBe("pass");
	},
);

const SHARDED_RUNNER = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const flag = process.argv.find((a) => a.startsWith("--shard="));
const [k, n] = flag ? flag.slice(8).split("/").map(Number) : [1, 1];
const files = fs.readdirSync(".").filter((f) => f.endsWith(".check.js")).sort().filter((_, i) => i % n === k - 1);
fs.appendFileSync("../shards.log", (flag ?? "whole") + " " + files.join(",") + "\\n");
let red = false;
for (const f of files) {
	try { execFileSync("node", [f], { stdio: "ignore" }); }
	catch { red = true; console.log(" FAIL  " + f + " > it fails"); }
}
process.exit(red ? 1 : 0);
`;

it("splits the whole run into fullTestShards shards, each in a slot of its own, red where either is (#2996)", async () => {
	write("shard.js", SHARDED_RUNNER);
	write("b.check.js", "throw new Error('red');");
	config({
		commands: { test: "node shard.js" },
		fullTestShards: 2,
	});
	const sharded = commit("sharded");
	const { log, admit } = admitted();
	const tester = localTester({ root: work, admit, exec: recordingExec().exec });

	expect(await tester.verdict(BATCH0, sharded)).toEqual({
		kind: "red",
		files: ["b.check.js"],
		failures: [{ file: "b.check.js", test: "it fails" }],
	});
	expect(log).toEqual([
		"hold",
		"spawned",
		"release",
		"hold",
		"spawned",
		"release",
	]);
	const shardsLog = path.join(work, ".claude", "worktrees", "shards.log");
	expect(fs.readFileSync(shardsLog, "utf8")).toBe(
		"--shard=1/2 a.check.js\n--shard=2/2 b.check.js\n",
	);

	fs.rmSync(shardsLog);
	expect(await tester.verdict(BATCH0, sharded, ["b.check.js"])).toMatchObject({
		kind: "red",
	});
	expect(fs.readFileSync(shardsLog, "utf8")).toBe(
		"whole a.check.js,b.check.js\n",
	);
});

it("hands every shard of a whole run the one timings file it resolved once, and a named run none (#4579)", async () => {
	write(
		"packs.js",
		`require("node:fs").appendFileSync("../packs.log", (process.argv[2] ?? "whole") + " " + (process.env.WFC_SHARD_TIMINGS ?? "none") + "\\n");`,
	);
	config({ commands: { test: "node packs.js" }, fullTestShards: 2 });
	const sharded = commit("packed");
	const asked: string[] = [];
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		timings: (dir) => {
			asked.push(dir);
			return `/timings/${asked.length}.csv`;
		},
	});
	vi.stubEnv("WFC_SHARD_TIMINGS", undefined);

	expect(await tester.verdict(BATCH0, sharded)).toEqual({ kind: "green" });
	expect(await tester.verdict(BATCH0, sharded, ["packs.js"])).toEqual({
		kind: "green",
	});
	expect(asked).toEqual([path.join(work, LANDER_WORKTREE)]);
	expect(
		fs.readFileSync(
			path.join(work, ".claude", "worktrees", "packs.log"),
			"utf8",
		),
	).toBe(
		"--shard=1/2 /timings/1.csv\n--shard=2/2 /timings/1.csv\npacks.js none\n",
	);
});

it("runs the Python suite after the last shard alone, where Python is routed (#2996)", async () => {
	write("shard.js", SHARDED_RUNNER);
	const pytest = path.join(tmp, "fake-pytest.js");
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync("../shards.log", "python\\n");`,
	);
	config({
		commands: { test: "node shard.js" },
		fullTestShards: 2,
		pythonRoutes: { "**/test_*.py": "test", "**/*.py": "program" },
	});
	const routed = commit("sharded python");

	expect(
		await localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
			pytest,
		}).verdict(BATCH0, routed),
	).toEqual({ kind: "green" });
	expect(
		fs.readFileSync(
			path.join(work, ".claude", "worktrees", "shards.log"),
			"utf8",
		),
	).toBe("--shard=1/2 a.check.js\n--shard=2/2 \npython\n");
});

it("names an earlier shard's failing files where a later one reaches no verdict, never calling it red (#2996)", async () => {
	write(
		"halves.js",
		`if (process.argv.includes("--shard=1/2")) { console.log(" FAIL  a.check.js > it fails"); process.exit(1); }
console.error("SUITE CEILING — killed 840s after vitest spawned"); process.exit(1);`,
	);
	config({ commands: { test: "node halves.js" }, fullTestShards: 2 });
	const halves = commit("red then killed");

	expect(
		await localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
		}).verdict(BATCH0, halves),
	).toEqual({
		kind: "unknown",
		reason:
			"node halves.js --shard=2/2 exited 1 killed: SUITE CEILING — killed 840s after vitest spawned, after a.check.js failed",
	});
});

it("names the shard that reached no verdict, and runs no later shard (#2996)", async () => {
	write(
		"ceiling.js",
		`console.error("SUITE CEILING — killed 840s after vitest spawned"); process.exit(1);`,
	);
	config({ commands: { test: "node ceiling.js" }, fullTestShards: 2 });
	const killed = commit("killed shard");
	const { log, admit } = admitted();

	expect(
		await localTester({
			root: work,
			admit,
			exec: recordingExec().exec,
		}).verdict(BATCH0, killed),
	).toEqual({
		kind: "unknown",
		reason:
			"node ceiling.js --shard=1/2 exited 1 killed: SUITE CEILING — killed 840s after vitest spawned",
	});
	expect(log.filter((l) => l === "hold")).toHaveLength(1);
});

it("names the suite ceiling as no verdict, never red, where the ceiling killed the run (#2696)", async () => {
	write(
		"ceiling.js",
		`console.error("SUITE CEILING — killed 840s after vitest spawned"); process.exit(1);`,
	);
	config({ commands: { test: "node ceiling.js" } });
	const killed = commit("killed");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, killed)).toEqual({
		kind: "unknown",
		reason:
			"node ceiling.js exited 1 killed: SUITE CEILING — killed 840s after vitest spawned",
	});
});

it("reruns only the named files, sending a Python one to pytest only where Python is routed", async () => {
	const pytest = path.join(tmp, "fake-pytest.js");
	const ran = path.join(tmp, "pytest-args");
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	write("b.check.js", "throw new Error('no')");
	write("test_x.py", "");
	const unrouted = commit("unrouted");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		pytest,
	});

	expect(
		await tester.verdict(BATCH0, unrouted, ["a.check.js", "test_x.py"]),
	).toEqual({
		kind: "green",
	});
	expect(fs.existsSync(ran)).toBe(false);

	config({ pythonRoutes: { "**/test_*.py": "test" } });
	const routed = commit("routed");
	expect(
		await tester.verdict(BATCH0, routed, ["a.check.js", "test_x.py"]),
	).toEqual({
		kind: "green",
	});
	expect(fs.readFileSync(ran, "utf8")).toBe("test_x.py\n");
});

describe("a run with memory held at 1000-1400 MB (#3764)", () => {
	const heldSlot = (mb: number) => () =>
		suiteSlot({
			chargeMb: 600,
			gate: () => null,
			memory: () => ({ ok: true, mb }),
			timeoutMs: 30,
			pollMs: 10,
			queueDir: tmp,
		});
	beforeEach(() => {
		vi.stubEnv(
			"WFC_PS",
			writePsStub(tmp, ["1 1024 small", "2 2097152 claude --holder"]),
		);
	});
	const holderLines = () =>
		fs
			.readFileSync(
				path.join(markersDir(work), ".lander-memory-holders.jsonl"),
				"utf8",
			)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));

	it.each([1000, 1200, 1400])(
		"reads a slot memory shuts at %i MB as a transient no verdict, and logs what held the memory",
		async (mb) => {
			const v = await localTester({
				root: work,
				admit: heldSlot(mb),
				exec: recordingExec().exec,
			}).verdict(BATCH0, passing, ["a.check.js"]);
			expect(v).toEqual({
				kind: "unknown",
				reason: `no suite slot by the ceiling (${mb} MB available against 1700 MB)`,
				transient: true,
			});
			expect(holderLines()[0]).toMatchObject({
				sha: passing,
				holders: [
					{ pid: "2", rssMb: 2048, command: "claude --holder" },
					{ pid: "1", rssMb: 1, command: "small" },
				],
			});
		},
	);

	it("logs a whole suite's memory refusal as a transient no verdict too", async () => {
		const v = await localTester({
			root: work,
			admit: heldSlot(1200),
			exec: recordingExec().exec,
		}).verdict(BATCH0, passing);
		expect(v).toEqual({
			kind: "unknown",
			reason: expect.stringMatching(/^no suite slot by the ceiling/),
			transient: true,
		});
		expect(holderLines()).toHaveLength(1);
	});

	it("leaves a slot the gate's count shut as no verdict, logging no memory holder", async () => {
		const v = await localTester({
			root: work,
			admit: () =>
				suiteSlot({
					chargeMb: 600,
					gate: () => ({ limb: "count" }),
					memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
					timeoutMs: 30,
					pollMs: 10,
					queueDir: tmp,
				}),
			exec: recordingExec().exec,
		}).verdict(BATCH0, passing, ["a.check.js"]);
		expect(v.kind).toBe("unknown");
		expect(
			fs.existsSync(
				path.join(markersDir(work), ".lander-memory-holders.jsonl"),
			),
		).toBe(false);
	});
});
