// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import {
	bootLink,
	checkoutScriptsDir,
	codeDir,
	dir,
	gitEnv,
	moreTicks,
	push,
	readLogLines,
	readTicks,
	refillCodeFixture,
	setLoopProc,
	startLoop,
	until,
} from "./refill-code-testkit.ts";

refillCodeFixture();

describe("the boot link (#3891)", () => {
	it("survives a refused tip that it names", async () => {
		await startLoop();
		await moreTicks(1);
		fs.writeFileSync(path.join(dir, "hold"), "");
		const bad = push({ "scripts/lib/marker.js": 'throw new Error("boom");\n' });
		fs.mkdirSync(path.join(codeDir, bad));
		fs.rmSync(bootLink());
		fs.symlinkSync(path.join(codeDir, bad), bootLink());
		fs.rmSync(path.join(dir, "hold"));
		await until(
			() => readLogLines().some((l) => l.startsWith("not adopting")),
			"the refusal",
		);
		expect(fs.existsSync(path.join(codeDir, bad, "scripts"))).toBe(true);
	});

	it("is followed through a symlinked code directory, pruning all but the image", async () => {
		const real = path.join(dir, "real-code");
		fs.mkdirSync(path.join(real, "stale"), { recursive: true });
		fs.symlinkSync(real, codeDir);
		const first = await startLoop();
		await moreTicks(1);
		const sha = path.basename(path.dirname(path.dirname(first)));
		expect(fs.readlinkSync(bootLink())).toBe(path.join(real, sha));
		expect(fs.readdirSync(real)).toEqual([sha]);
	});

	it("follows the loop's image, so an adoption's pruning never leaves it dangling", async () => {
		const first = await startLoop();
		await moreTicks(1);
		expect(fs.readlinkSync(bootLink())).toBe(path.dirname(path.dirname(first)));
		const tip = push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(() => readTicks().some((l) => l.includes(" two ")), "two");
		await moreTicks(2);
		expect(fs.readlinkSync(bootLink())).toBe(path.join(codeDir, tip));
		expect(fs.readdirSync(codeDir).sort()).toEqual(
			[path.basename(path.dirname(path.dirname(first))), tip].sort(),
		);
	});

	it("keeps a worktree a live process runs from until it exits, pruning the rest (#4548)", async () => {
		const held = path.join(codeDir, "held");
		const idle = path.join(codeDir, "idle");
		fs.mkdirSync(path.join(held, "scripts"), { recursive: true });
		fs.mkdirSync(idle, { recursive: true });
		const lander = path.join(held, "scripts", "queue-lander.js");
		fs.writeFileSync(lander, "setInterval(() => {}, 1000);\n");
		const holder = keptSpawn("concurrent").spawn(
			process.execPath,
			[lander, "run"],
			{
				stdio: "ignore",
				env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
			},
		);
		try {
			await startLoop();
			await moreTicks(2);
			expect(fs.existsSync(idle)).toBe(false);
			expect(fs.existsSync(held)).toBe(true);
			expect(
				readLogLines().filter((l) => l.startsWith(`keeping ${held} `)),
			).toEqual([`keeping ${held} while pid ${holder.pid} runs from it`]);
		} finally {
			holder.kill("SIGKILL");
		}
		await until(() => !fs.existsSync(held), "the held worktree's removal");
	});

	it("keeps every worktree where /proc will not read, logging it once (#4548)", async () => {
		const idle = path.join(codeDir, "idle");
		fs.mkdirSync(idle, { recursive: true });
		await startLoop({ WFC_PROC: path.join(dir, "no-proc") });
		await moreTicks(2);
		expect(fs.existsSync(idle)).toBe(true);
		expect(
			readLogLines().filter((l) => l.startsWith("keeping every worktree")),
		).toHaveLength(1);
	});

	it("keeps the worktrees where it will not move, logging why", async () => {
		const stale = path.join(codeDir, "stale");
		fs.mkdirSync(stale, { recursive: true });
		fs.mkdirSync(path.join(bootLink(), "x"), { recursive: true });
		await startLoop();
		await moreTicks(1);
		expect(readLogLines().join("\n")).toContain("boot link not moved to ");
		expect(fs.existsSync(stale)).toBe(true);
	});

	it("leaves the link and the worktrees alone for an image outside the code directory", async () => {
		const worktree = path.join(codeDir, "named");
		fs.mkdirSync(worktree, { recursive: true });
		fs.symlinkSync(worktree, bootLink());
		setLoopProc(
			keptSpawn("concurrent").spawn(
				process.execPath,
				[path.join(checkoutScriptsDir(), "refill-loop.js"), "run"],
				{ env: { ...gitEnv, FIXTURE_DIR: dir }, stdio: "ignore" },
			),
		);
		await until(() => readTicks().length > 1, "two ticks");
		expect(fs.readlinkSync(bootLink())).toBe(worktree);
		expect(fs.existsSync(worktree)).toBe(true);
	});
});
