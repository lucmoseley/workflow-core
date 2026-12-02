// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineTemplate, trioTemplate } from "./git-fixture.ts";
import { hostPackage } from "./host-package.js";
import { scriptPath } from "./script-path.js";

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

	it("returns an outcome naming the package, the worktree and the lockfile route where nobody has it", () => {
		expect(hostPackage("wfc-fake-yaml", own)).toEqual({
			ok: false,
			message: `wfc-fake-yaml is not installed in ${host}, so this check cannot run. Add it from a session worktree: \`npm install --ignore-scripts --save-dev --save-exact wfc-fake-yaml --package-lock-only\`, then \`node ${scriptPath("session-checkout.js")} attach\`.`,
		});
	});

	it("quotes a plugin root with a space once in the attach step", () => {
		vi.stubEnv("WFC_SCRIPT_ROOT", "/no such/plugin");

		const r = hostPackage("wfc-fake-yaml", own);

		expect(r.ok ? "" : r.message).toContain(
			"`node '/no such/plugin/scripts/session-checkout.js' attach`",
		);
	});
});

describe("hostPackage from a linked worktree (#6146)", () => {
	const template = defineTemplate(trioTemplate());
	let main: string;
	let tree: string;
	let cwd: string;
	beforeEach(() => {
		template.instantiate(path.join(tmp, "trio"));
		main = path.join(tmp, "trio", "shared");
		tree = path.join(tmp, "trio", "wt");
		vi.stubEnv("CLAUDE_PROJECT_DIR", undefined);
		cwd = process.cwd();
		process.chdir(tree);
	});
	afterEach(() => {
		process.chdir(cwd);
	});

	it("loads the package the worktree alone installed", () => {
		install(tree, "wfc-fake-tree-only");

		expect(hostPackage("wfc-fake-tree-only", own)).toEqual({
			ok: true,
			module: { who: tree },
		});
	});

	it("loads the worktree's copy where the session declares the main checkout, as a hook does", () => {
		vi.stubEnv("CLAUDE_PROJECT_DIR", main);
		install(tree, "wfc-fake-declared");

		expect(hostPackage("wfc-fake-declared", own)).toEqual({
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
