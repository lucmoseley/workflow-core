// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { bootProgram } from "./refill-code.js";
import {
	bootLink,
	checkoutScriptsDir,
	codeDir,
	dev,
	dir,
	git,
	gitEnv,
	push,
	pushRealLoop,
	refillCodeFixture,
	short,
} from "./refill-code-testkit.ts";

refillCodeFixture();

const emptyRepo = defineTemplate(emptyRepoTemplate);

describe("the boot link (#3891)", () => {
	it("is made at the verified tip where no loop has made it, and kept once it resolves", () => {
		const tip = git(dev, "rev-parse", "HEAD");
		const program = path.join(bootLink(), "scripts/refill-loop.js");
		expect(bootProgram({ scriptsDir: checkoutScriptsDir(), codeDir })).toEqual({
			program,
			fetchError: null,
		});
		expect(fs.readlinkSync(bootLink())).toBe(path.join(codeDir, tip));
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		expect(bootProgram({ scriptsDir: checkoutScriptsDir(), codeDir })).toEqual({
			program,
		});
		expect(fs.readlinkSync(bootLink())).toBe(path.join(codeDir, tip));
	});

	it("is replaced where it names a worktree gone", () => {
		fs.mkdirSync(path.dirname(bootLink()), { recursive: true });
		fs.symlinkSync(path.join(codeDir, "gone"), bootLink());
		bootProgram({ scriptsDir: checkoutScriptsDir(), codeDir });
		expect(fs.readlinkSync(bootLink())).toBe(
			path.join(codeDir, git(dev, "rev-parse", "HEAD")),
		);
	});

	it("is not made for a plugin install, nor where the code will not launch", () => {
		const plugin = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(plugin, { recursive: true });
		expect(bootProgram({ scriptsDir: plugin, codeDir })).toEqual({
			program: path.join(plugin, "refill-loop.js"),
		});
		const empty = emptyRepo.instantiate(path.join(dir, "empty"));
		expect(bootProgram({ scriptsDir: empty, codeDir })).toEqual({
			error: expect.stringMatching(/^no \S+ in /),
		});
		expect(fs.existsSync(bootLink())).toBe(false);
	});

	it("is no plugin install's, though another checkout's link resolves on this machine", () => {
		bootProgram({ scriptsDir: checkoutScriptsDir(), codeDir });
		const plugin = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(plugin, { recursive: true });
		expect(bootProgram({ scriptsDir: plugin, codeDir })).toEqual({
			program: path.join(plugin, "refill-loop.js"),
		});
	});

	it("is not made at a tip that does not load", () => {
		const bad = push({ "scripts/lib/marker.js": 'throw new Error("boom");\n' });
		expect(bootProgram({ scriptsDir: checkoutScriptsDir(), codeDir })).toEqual({
			error: expect.stringContaining(
				`${short(bad)}'s program does not load: exit 1, Error: boom`,
			),
		});
		expect(fs.existsSync(bootLink())).toBe(false);
	});

	it("resumes at boot past a syntax error in the shared checkout's refill-loop.js", () => {
		const { tip, main } = pushRealLoop();
		const state = path.join(dir, "state");
		const env = {
			...gitEnv,
			HOME: dir,
			WFC_REFILL_DIR: state,
			CLAUDE_PROJECT_DIR: main,
			CLAUDE_CONFIG_DIR: path.join(dir, ".claude"),
			WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
		};
		const stateCode = path.join(state, ".refill-loop-code");
		const boot = bootProgram({
			scriptsDir: path.join(main, "scripts"),
			codeDir: stateCode,
		});
		if ("error" in boot) throw new Error(boot.error);
		fs.writeFileSync(
			path.join(state, ".refill-loop-control.json"),
			JSON.stringify({
				runFrom: Date.now(),
				stopRequested: false,
				seats: [],
				scope: { mode: "normal", repos: [main] },
			}),
		);
		fs.appendFileSync(
			path.join(main, "scripts/refill-loop.js"),
			"\nthis is not javascript (\n",
		);
		const r = keptSpawn("concurrent").spawnSync(
			process.execPath,
			[boot.program, "boot-resume"],
			{
				cwd: dir,
				env,
				encoding: "utf8",
			},
		);
		expect(r.status, r.stderr).toBe(0);
		const pid = Number(/resumed .*, pid (\d+)/.exec(r.stdout)?.[1]);
		expect(pid, r.stdout).toBeGreaterThan(0);
		try {
			expect(
				fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[1],
			).toBe(path.join(stateCode, tip, "scripts", "refill-loop.js"));
		} finally {
			process.kill(-pid, "SIGKILL");
		}
		expect(
			fs.readFileSync(path.join(state, ".refill-loop.log"), "utf8"),
		).toContain("boot resume: resumed");
	});
});
