// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { markersDir } from "./marker-root.js";
import { shellQuote } from "./sh-quote.mts";

const roots: string[] = [];
function freshRoot(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "marker-root-"));
	roots.push(dir);
	return dir;
}
afterEach(() => {
	for (const r of roots.splice(0))
		fs.rmSync(r, { recursive: true, force: true });
});

const readRootDotfiles = (root: string) =>
	fs
		.readdirSync(root)
		.filter((f) => f.startsWith(".") && f !== ".claude" && f !== ".git");

describe("marker-root.js", () => {
	it("resolves under .claude/tmp/markers and creates the directory", () => {
		const root = freshRoot();
		const dir = markersDir(root);
		expect(dir).toBe(path.join(root, ".claude", "tmp", "markers"));
		expect(fs.existsSync(dir)).toBe(true);
	});
});

describe("marker-root.sh", () => {
	const run = (root: string, fn: string) =>
		spawnSync(
			"bash",
			[
				"-c",
				`source ${shellQuote(path.resolve(__dirname, "marker-root.sh"))} && ${fn}`,
			],
			{ encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } },
		).stdout;

	it("gr_markers_dir resolves under .claude/tmp/markers and creates it", () => {
		const root = freshRoot();
		expect(run(root, "gr_markers_dir")).toBe(
			path.join(root, ".claude", "tmp", "markers"),
		);
		expect(fs.existsSync(path.join(root, ".claude", "tmp", "markers"))).toBe(
			true,
		);
	});

	it("propagates gr_root's empty disarm signal rather than falling back to cwd", () => {
		const out = spawnSync(
			"bash",
			[
				"-c",
				`source ${shellQuote(path.resolve(__dirname, "marker-root.sh"))} && gr_root() { :; }; gr_markers_dir`,
			],
			{ encoding: "utf8" },
		).stdout;
		expect(out).toBe("");
	});
});

describe("marker-root.sh and marker-root.js agree byte for byte", () => {
	const both = (declared: string) => {
		const env = {
			...process.env,
			CLAUDE_PROJECT_DIR: declared,
			GIT_CEILING_DIRECTORIES: path.dirname(fs.realpathSync(declared)),
		};
		const sh = spawnSync(
			"bash",
			[
				"-c",
				`source ${shellQuote(path.resolve(__dirname, "marker-root.sh"))} && gr_markers_dir`,
			],
			{ encoding: "utf8", env },
		);
		const js = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(require(${JSON.stringify(path.resolve(__dirname, "marker-root.js"))}).markersDir())`,
			],
			{ encoding: "utf8", env },
		);
		expect(js.stderr).toBe("");
		return { sh: sh.stdout, js: js.stdout };
	};
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, stdio: "ignore" });
	const linked = defineTemplate((root) => {
		const main = path.join(root, "main");
		fs.mkdirSync(main);
		git(main, "init", "-q");
		git(main, "config", "user.email", "test@example.com");
		git(main, "config", "user.name", "test");
		git(main, "commit", "-q", "--allow-empty", "--no-verify", "-m", "x");
		git(main, "worktree", "add", "-q", path.join(root, "wt"));
	});

	it.each([
		["a plain directory", (root: string) => root],
		[
			"a directory reached through a symlink",
			(root: string) => {
				const real = path.join(root, "real");
				fs.mkdirSync(real);
				fs.symlinkSync(real, path.join(root, "link"));
				return path.join(root, "link");
			},
		],
		[
			"a linked worktree",
			(root: string) => path.join(linked.instantiate(root), "wt"),
		],
	])("both name the same markers directory from %s", (_name, declare) => {
		const got = both(declare(fs.realpathSync(freshRoot())));
		expect(got.sh).toBe(got.js);
		expect(got.js).toMatch(/\/\.claude\/tmp\/markers$/);
	});
});

describe("hook-wired writers leave no marker at the host root (F8)", () => {
	const emptyRepo = defineTemplate(emptyRepoTemplate);

	it("concision-backstop.sh's start mode writes no root dotfile", () => {
		const root = emptyRepo.instantiate(freshRoot());
		const r = spawnSync(
			path.resolve(__dirname, "..", "concision-backstop.sh"),
			["start"],
			{
				input: JSON.stringify({ session_id: "probe-sid" }),
				encoding: "utf8",
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: root,
					CLAUDE_CONFIG_DIR: path.join(root, "config"),
				},
				cwd: root,
			},
		);
		expect(r.status).toBe(0);
		expect(readRootDotfiles(root)).toEqual([]);
		expect(
			fs.existsSync(
				path.join(
					root,
					".claude",
					"tmp",
					"markers",
					".concision-base-probe-sid",
				),
			),
		).toBe(true);
	});

	it("hook-block.js's blockStop writes no root dotfile", () => {
		const root = freshRoot();
		const call = `require(${JSON.stringify(
			path.resolve(__dirname, "hook-block.js"),
		)}).blockStop({ prefix: ".t-", sessionId: "probe-sid", reason: "seen" })`;
		const r = keptSpawn("boundary").spawnSync("node", ["-e", call], {
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, WFC_REPO_ROOT: root },
		});
		expect(r.status).toBe(0);
		expect(readRootDotfiles(root)).toEqual([]);
		expect(
			fs.existsSync(
				path.join(root, ".claude", "tmp", "markers", ".t-probe-sid"),
			),
		).toBe(true);
	});

	it("guard-render.js's writeLatches writes no root dotfile for its latch", () => {
		const root = freshRoot();
		const call = `require(${JSON.stringify(
			path.resolve(__dirname, "guard-render.js"),
		)}).writeLatches({ root: process.argv[1], payload: { session_id: "probe-sid" }, log: () => process.exit(3) }, [{ name: "file-claim", text: "" }])`;
		const r = keptSpawn("boundary").spawnSync("node", ["-e", call, root], {
			encoding: "utf8",
		});
		expect(r.status).toBe(0);
		expect(readRootDotfiles(root)).toEqual([]);
		const markers = fs
			.readdirSync(path.join(root, ".claude", "tmp", "markers"))
			.filter((f) => f.startsWith(".rule-injected-"));
		expect(markers).not.toEqual([]);
	});

	it("SANITY CHECK — rootDotfiles catches a marker written at the bare root", () => {
		const root = freshRoot();
		fs.writeFileSync(path.join(root, ".t-mutation-check"), "1");
		expect(readRootDotfiles(root)).toEqual([".t-mutation-check"]);
	});
});
