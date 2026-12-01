// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostPackage } from "./host-package.js";

let tmp: string;
let host: string;
let own: string;
beforeEach(() => {
	tmp = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "host-package-")),
	);
	host = path.join(tmp, "host");
	own = path.join(tmp, "own");
	fs.mkdirSync(host);
	fs.mkdirSync(own);
	vi.stubEnv("CLAUDE_PROJECT_DIR", host);
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

function install(root: string, name: string): void {
	const dir = path.join(root, "node_modules", name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "package.json"),
		JSON.stringify({ name, main: "index.js" }),
	);
	fs.writeFileSync(path.join(dir, "index.js"), `exports.who = "${root}";`);
}

describe("hostPackage", () => {
	it("loads the package from the host root's own install", () => {
		install(host, "wfc-fake-yaml");

		expect(hostPackage("wfc-fake-yaml", own)).toEqual({
			ok: true,
			module: { who: host },
		});
	});

	it("takes the host's copy over the caller's where both have it", () => {
		install(host, "wfc-fake-yaml");
		install(own, "wfc-fake-yaml");

		expect(hostPackage("wfc-fake-yaml", own)).toEqual({
			ok: true,
			module: { who: host },
		});
	});

	it("falls back to the caller's install, as in a core checkout", () => {
		install(own, "wfc-fake-yaml");

		expect(hostPackage("wfc-fake-yaml", own)).toEqual({
			ok: true,
			module: { who: own },
		});
	});

	it("returns an outcome naming the package, the dir it looked in and the lockfile route where nobody has it", () => {
		const r = hostPackage("wfc-fake-yaml", own);

		expect(r.ok).toBe(false);
		const message = r.ok ? "" : r.message;
		expect(message).toContain(`wfc-fake-yaml is not installed in ${host}`);
		expect(message).toContain(
			"npm install --ignore-scripts --save-dev --save-exact wfc-fake-yaml --package-lock-only",
		);
		expect(message).toContain("session-checkout.js attach");
		expect(message).not.toContain("Install it there");
	});
});

describe("hostPackage from a linked worktree", () => {
	let main: string;
	let tree: string;
	let cwd: string;
	const git = (dir: string, ...args: string[]) =>
		execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
	beforeEach(() => {
		main = path.join(tmp, "main");
		tree = path.join(tmp, "tree");
		fs.mkdirSync(main);
		git(main, "init", "-q", "-b", "main");
		git(
			main,
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"seed",
		);
		git(main, "worktree", "add", "-q", tree);
		vi.stubEnv("CLAUDE_PROJECT_DIR", "");
		cwd = process.cwd();
		process.chdir(tree);
	});
	afterEach(() => {
		process.chdir(cwd);
		vi.unstubAllEnvs();
	});

	it("loads the package the worktree alone installed", () => {
		install(tree, "wfc-fake-tree-only");

		expect(hostPackage("wfc-fake-tree-only", own)).toEqual({
			ok: true,
			module: { who: tree },
		});
	});

	it("takes the worktree's copy over the main checkout's", () => {
		install(main, "wfc-fake-both");
		install(tree, "wfc-fake-both");

		expect(hostPackage("wfc-fake-both", own)).toEqual({
			ok: true,
			module: { who: tree },
		});
	});
});
