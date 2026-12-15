// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROWS } from "./lib/commit-msg-rows.js";
import { installCommitMsgHook } from "./lib/commit-msg-testkit.ts";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";

const ROOT = path.join(__dirname, "..");

let dir: string;
let hooks: string;
let plugin = ROOT;

beforeEach(() => {
	dir = mkScratchDir("commit-msg-dispatch-");
	hooks = mkScratchDir("commit-msg-dispatch-hooks-");
	initGitRepo(dir, hooks);
	installCommitMsgHook(hooks);
	plugin = ROOT;
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(hooks, { recursive: true, force: true });
});

const git = (args: string[]) => {
	const r = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir, WFC_PLUGIN_ROOT: plugin },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

let change = 0;
const commit = (message: string) => {
	change += 1;
	fs.writeFileSync(path.join(dir, "a.md"), `a ${change}\n`);
	git(["add", "a.md"]);
	return git(["commit", "-q", "-m", message]);
};
const head = () => git(["rev-parse", "-q", "--verify", "HEAD"]).out.trim();

describe("the registry", () => {
	it("gates on all six checks in the hook's order", () => {
		expect(
			ROWS.map((r) => [r.id, r.policy, r.when?.unlessRoutes ?? null]),
		).toEqual([
			["closing-keyword", "gate", ["replay"]],
			["subject", "gate", ["replay"]],
			["weakens-line", "gate", ["replay", "merge"]],
			["rulings-trailer", "gate", ["replay", "merge"]],
			["ruling-anchors", "gate", ["replay", "merge"]],
			["machinery-assessment", "gate", ["replay", "merge"]],
		]);
	});
});

describe("the real hook", () => {
	it("lands a clean message", () => {
		const r = commit("Add a line");
		expect(r).toEqual({ status: 0, out: "OK: no weakened check staged.\n" });
	});

	it("refuses at the first red, the checks after it unrun", () => {
		const before = head();
		const r = commit(`Add ${"x".repeat(80)}\n\nFixes #12\n`);
		expect(r.status).toBe(1);
		expect(r.out).toContain("commit-msg:");
		expect(r.out).toContain("#12");
		expect(r.out).not.toContain("over the 72-character limit");
		expect(head()).toBe(before);
	});

	it("refuses every commit where the dispatcher is missing, naming it", () => {
		plugin = mkScratchDir("commit-msg-dispatch-plugin-");
		fs.mkdirSync(path.join(plugin, "scripts"));
		fs.symlinkSync(
			path.join(ROOT, "scripts", "lib"),
			path.join(plugin, "scripts", "lib"),
		);
		const dispatcher = path.join(plugin, "scripts", "commit-msg-dispatch.js");
		try {
			const before = head();
			const r = commit("Add a line");
			expect(r.status).toBe(1);
			expect(r.out).toBe(
				`commit-msg: ${dispatcher} is missing, so the message checks did not run.\n  Refusing rather than passing the message unread (#138).\n`,
			);
			expect(head()).toBe(before);
		} finally {
			fs.rmSync(plugin, { recursive: true, force: true });
		}
	});

	it("refuses in one line where the dispatcher's lib/hook-entry.js will not load", () => {
		plugin = mkScratchDir("commit-msg-dispatch-plugin-");
		const lib = path.join(plugin, "scripts", "lib");
		fs.mkdirSync(lib, { recursive: true });
		fs.copyFileSync(
			path.join(ROOT, "scripts", "commit-msg-dispatch.js"),
			path.join(plugin, "scripts", "commit-msg-dispatch.js"),
		);
		for (const name of fs.readdirSync(path.join(ROOT, "scripts", "lib")))
			if (name !== "hook-entry.js")
				fs.symlinkSync(
					path.join(ROOT, "scripts", "lib", name),
					path.join(lib, name),
				);
		try {
			const before = head();
			const r = commit("Add a line");
			expect(r.status).not.toBe(0);
			expect(r.out).toBe(
				"commit-msg: the dispatcher threw: Cannot find module './lib/hook-entry.js'\n",
			);
			expect(head()).toBe(before);
		} finally {
			fs.rmSync(plugin, { recursive: true, force: true });
		}
	});
});
