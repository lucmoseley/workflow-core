// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	gate,
	git,
	readCommitted,
	readHead,
	readIndex,
	readLastRun,
	run,
	runShowingHooks,
	sb,
	write,
} from "./lib/commit-paths-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { installLib } from "./lib/lib-install-testkit.ts";
import { isNodePath } from "./lib/test-kind.mts";

describe("a hook refusal — exit 3, intent-add left for a safe re-run", () => {
	it("passes the gate's output through, keeps the intent-add entry, and a re-run after the fix commits cleanly", () => {
		gate();
		write("gate-refuses");
		write("new.md");
		write("a.md", "edited\n");
		const tip = readHead();

		const refused = runShowingHooks(["-m", "gated", "--", "new.md", "a.md"]);
		expect(refused.status).toBe(3);
		expect(refused.stderr).toContain("gate: fix the widget");
		expect(refused.stderr).toMatch(/a hook refused the commit \(exit 1\)/);
		expect(refused.stderr).toMatch(
			/intent-add entries for new\.md are left in the index.*re-running the same command/s,
		);
		expect(readHead()).toBe(tip);
		expect(git("ls-files", "--", "new.md")).toBe("new.md\n");

		fs.rmSync(path.join(sb.repo, "gate-refuses"));
		const again = run(["-m", "gated", "--", "new.md", "a.md"]);
		expect(again.status).toBe(0);
		expect(readCommitted()).toBe("gated\nM\ta.md\nA\tnew.md");
		expect(git("status", "--porcelain")).toBe("");
	});
});

describe("git's own refusals — exit 3, relayed", () => {
	it("passes a held index.lock through, leaving the lock in place", () => {
		write("a.md", "edited\n");
		const tip = readHead();
		const lock = path.join(sb.repo, ".git", "index.lock");
		fs.writeFileSync(lock, "");
		let r: ReturnType<typeof runShowingHooks>;
		try {
			r = runShowingHooks(["-m", "x", "--", "a.md"]);
			expect(fs.existsSync(lock)).toBe(true);
		} finally {
			fs.rmSync(lock);
		}
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(/index\.lock': File exists\./);
		expect(r.stderr).toContain("git or a hook refused the commit (exit 128)");
		expect(readHead()).toBe(tip);
		expect(readLastRun()).toMatchObject({
			outcome: "git-refused",
			pre_lock_ms: 0,
		});
	});

	it("passes a refusal of the intent-add through, saying nothing was intent-added", () => {
		write("new.md");
		const before = readIndex();
		const dotGit = path.join(sb.repo, ".git");
		fs.chmodSync(dotGit, 0o555);
		let r: ReturnType<typeof run>;
		try {
			r = run(["-m", "x", "--", "new.md"]);
		} finally {
			fs.chmodSync(dotGit, 0o755);
		}
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("Permission denied");
		expect(r.stderr).toMatch(/nothing was intent-added\. Re-run once/);
		expect(r.stderr).not.toContain("left in the index");
		expect(readIndex()).toBe(before);
		expect(readLastRun()).toMatchObject({
			outcome: "git-refused",
			pre_lock_ms: 0,
		});
	});

	it("passes a stale HEAD.lock through, relaying the git error", () => {
		write("a.md", "edited\n");
		const tip = readHead();
		const headLock = path.join(sb.repo, ".git", "HEAD.lock");
		fs.writeFileSync(headLock, "");
		let r: ReturnType<typeof runShowingHooks>;
		try {
			r = runShowingHooks(["-m", "x", "--", "a.md"]);
		} finally {
			fs.rmSync(headLock);
		}
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(
			/fatal: cannot lock ref 'HEAD': Unable to create '.*HEAD\.lock': File exists\./,
		);
		expect(r.stderr).toContain("git or a hook refused the commit (exit 128)");
		expect(readHead()).toBe(tip);
		expect(readLastRun()).toMatchObject({
			outcome: "git-refused",
			pre_lock_ms: 0,
		});
	});

	it("logs a commit's outcome, its pre-lock ms and the wall git timed each hook at (#8054)", () => {
		gate();
		write("new.md");
		expect(run(["-m", "x", "--", "new.md"]).status).toBe(0);
		const row = readLastRun();
		expect(row).toMatchObject({
			kind: "commit-path",
			mode: "commit",
			outcome: "committed",
			pre_lock_ms: 0,
			pre_lock: null,
			prepare_commit_msg_ms: null,
			refusing_hook: null,
		});
		expect(row?.pre_commit_ms).toEqual(expect.any(Number));
		expect(row?.run_id).toEqual(expect.any(String));
	});

	it("names the hook that refused the commit (#8054)", () => {
		gate();
		fs.writeFileSync(path.join(sb.repo, "gate-refuses"), "");
		write("new.md");
		expect(run(["-m", "x", "--", "new.md"]).status).toBe(3);
		expect(readLastRun()).toMatchObject({
			outcome: "git-refused",
			refusing_hook: "pre-commit",
		});
	});
});

describe("an adopter's plugin copy", () => {
	const readModulesAbove = (start: string) => {
		const found: string[] = [];
		for (let d = start; d !== path.dirname(d); d = path.dirname(d))
			if (fs.existsSync(path.join(d, "node_modules")))
				found.push(path.join(d, "node_modules"));
		return found;
	};

	it("names each node_modules above a directory, so a stray one is named on failure (#6628)", () => {
		const deep = path.join(sb.dir, "above", "mid", "low");
		fs.mkdirSync(deep, { recursive: true });
		fs.mkdirSync(path.join(sb.dir, "above", "node_modules"));
		expect(readModulesAbove(deep)).toContain(
			path.join(sb.dir, "above", "node_modules"),
		);
	});

	it("runs as an adopter's plugin copy with Node alone, no node_modules anywhere above it (#587)", () => {
		const plugin = path.join(sb.dir, "plugin", "scripts");
		installLib(path.join(plugin, "lib"), {
			keep: (f) => isNodePath(f) || f.endsWith(".json"),
		});
		fs.copyFileSync(
			path.join(__dirname, "commit-paths.js"),
			path.join(plugin, "commit-paths.js"),
		);
		expect(readModulesAbove(plugin)).toEqual([]);

		write("a.md", "edited\n");
		const { NODE_PATH: _, ...env } = process.env;
		const r = keptSpawn("boundary").spawnSync(
			"node",
			[path.join(plugin, "commit-paths.js"), "-m", "plugin", "--", "a.md"],
			{
				cwd: sb.repo,
				env: { ...env, CLAUDE_CONFIG_DIR: sb.home },
				encoding: "utf8",
			},
		);
		expect(r.stderr).not.toContain("Cannot find module");
		expect(r.status).toBe(0);
		expect(readCommitted()).toBe("plugin\nM\ta.md");
	});
});
