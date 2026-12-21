// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { noop } from "./noop.js";
import { makeProcRoot, writeCwd } from "./proc-fake.ts";
import { codeUpdater, launchProgram, readRunningCode } from "./refill-code.js";
import {
	checkout,
	codeDir,
	dir,
	git,
	gitEnv,
	push,
	pushRealLoop,
	refillCodeFixture,
} from "./refill-code-testkit.ts";
import { runInProcessAsync } from "./run-in-process.js";

refillCodeFixture();

describe("readRunningCode", () => {
	it("reads the loop's command line from a WFC_PROC root, not the real /proc (#3587)", () => {
		const fake = makeProcRoot();
		vi.stubEnv("WFC_PROC", fake.root);
		try {
			fake.proc(4242, { argv: "node scripts/refill-loop.js" });
			writeCwd(fake.root, "4242", fake.root);
			expect(readRunningCode(4242, codeDir)).toEqual({
				code: "a plugin install",
			});
		} finally {
			fake.remove();
		}
	});
});

describe("launchProgram", () => {
	it("launches from a loop-owned worktree at origin's tip, never the checkout's working tree", () => {
		fs.writeFileSync(
			path.join(checkout, "scripts/lib/marker.js"),
			'module.exports = "uncommitted";\n',
		);
		const tip = push({
			"scripts/lib/marker.js": 'module.exports = "pushed";\n',
		});
		const launch = launchProgram({
			scriptsDir: path.join(checkout, "scripts"),
			codeDir,
		});
		expect(launch).toEqual({
			program: path.join(codeDir, tip, "scripts/refill-loop.js"),
			fetchError: null,
		});
		expect(
			fs.readFileSync(path.join(codeDir, tip, "scripts/lib/marker.js"), "utf8"),
		).toContain("pushed");
	});

	it("checks a new tip out in place in a worktree nothing runs from, never in one a live process does (#5426)", () => {
		const scriptsDir = path.join(checkout, "scripts");
		const treeOf = () => {
			const launch = launchProgram({ scriptsDir, codeDir });
			if ("error" in launch) throw new Error(launch.error);
			return path.dirname(path.dirname(launch.program));
		};
		const ino = (tree: string) =>
			fs.statSync(path.join(tree, "scripts/refill-loop.js")).ino;
		const first = treeOf();
		const firstIno = ino(first);
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		const second = treeOf();
		expect(fs.existsSync(first)).toBe(false);
		expect(ino(second)).toBe(firstIno);
		expect(git(second, "status", "--porcelain", "--ignored")).toBe("");
		const holder = keptSpawn("concurrent").spawn(
			process.execPath,
			["-e", "setInterval(() => {}, 1000)"],
			{
				cwd: second,
				stdio: "ignore",
			},
		);
		try {
			const secondIno = ino(second);
			push({ "scripts/lib/marker.js": 'module.exports = "three";\n' });
			const third = treeOf();
			expect(ino(second)).toBe(secondIno);
			expect(ino(third)).not.toBe(secondIno);
		} finally {
			holder.kill("SIGKILL");
		}
	});

	it("launches a plugin install's own program, its code having no checkout", () => {
		const plugin = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(plugin, { recursive: true });
		expect(launchProgram({ scriptsDir: plugin, codeDir })).toEqual({
			program: path.join(plugin, "refill-loop.js"),
		});
		expect(
			codeUpdater({
				program: path.join(plugin, "refill-loop.js"),
				codeDir,
				log: noop,
			}),
		).toBeNull();
	});
});

describe("a worktree a kill cut short", () => {
	it("is checked out again, though its program is there", () => {
		const scriptsDir = path.join(checkout, "scripts");
		const launch = launchProgram({ scriptsDir, codeDir });
		if ("error" in launch) throw new Error(launch.error);
		const worktree = path.dirname(path.dirname(launch.program));
		fs.rmSync(
			path.resolve(worktree, git(worktree, "rev-parse", "--git-path", "index")),
		);
		fs.rmSync(path.join(worktree, "scripts/lib/marker.js"));
		expect(launchProgram({ scriptsDir, codeDir })).toEqual(launch);
		expect(fs.existsSync(path.join(worktree, "scripts/lib/marker.js"))).toBe(
			true,
		);
	});
});

describe("start", () => {
	it("spawns run from the loop-owned worktree at origin's tip, never the main checkout's working tree", async () => {
		const { tip, main } = pushRealLoop();
		fs.appendFileSync(
			path.join(main, "scripts", "refill-loop.js"),
			"\n// dirty\n",
		);
		const state = path.join(dir, "state");
		const r = await runInProcessAsync(
			path.join(main, "scripts", "refill-loop.js"),
			["start"],
			{
				cwd: main,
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
		const pid = Number(/refill loop started: pid (\d+)/.exec(r.stdout)?.[1]);
		expect(pid, r.stdout + r.stderr).toBeGreaterThan(0);
		try {
			expect(
				fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[1],
			).toBe(
				path.join(state, ".refill-loop-code", tip, "scripts", "refill-loop.js"),
			);
		} finally {
			process.kill(-pid, "SIGKILL");
		}
	});
});
