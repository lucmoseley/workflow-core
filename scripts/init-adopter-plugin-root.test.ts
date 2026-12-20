// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	adoptWith,
	buildEnvSkippingPypdfProbe,
	CORE,
	fakeClaude,
	init,
	initialised,
	made,
	repo,
	SCRIPT,
	upgradeAfterInit,
} from "./init-adopter-fixture.ts";
import { HOOKS, renderHookShim } from "./lib/adopter-skeleton.js";
import { installPathFor } from "./lib/plugin-state.js";
import { runInProcess } from "./lib/run-in-process.js";

describe("the rules file's core commands (#654)", () => {
	it("a fresh init spells them at the plugin root, and an upgrade at the same root leaves the file byte-identical", () => {
		const { dir } = initialised("A");
		const at = path.join(dir, ".claude/workflow-core.md");
		const written = fs.readFileSync(at, "utf8");
		const ref = path.join(dir, ".claude/workflow-core.reference.md");
		const reference = fs.readFileSync(ref, "utf8");
		expect(written).toContain(`\`${CORE}/scripts/bg-run.sh check <name>\``);
		expect(written).not.toMatch(/\b(?:node|bash) scripts\//);
		expect(reference).toContain(`\`node ${CORE}/scripts/status-report.js\``);
		expect(reference).toContain("## Plugin provenance");
		const lines = upgradeAfterInit(dir);
		expect(fs.readFileSync(at, "utf8")).toBe(written);
		expect(fs.readFileSync(ref, "utf8")).toBe(reference);
		expect(lines.filter((l) => l.includes("workflow-core."))).toEqual([]);
	});
});

describe("init then upgrade (#1501)", () => {
	function snapshot(dir: string) {
		const files: Record<string, string> = {};
		const walk = (rel: string) => {
			for (const e of fs.readdirSync(path.join(dir, rel), {
				withFileTypes: true,
			})) {
				const at = path.join(rel, e.name);
				if (at === ".git") continue;
				if (e.isDirectory()) walk(at);
				else {
					const mode = fs.statSync(path.join(dir, at)).mode & 0o777;
					files[at] =
						`${mode.toString(8)} ${fs.readFileSync(path.join(dir, at), "base64")}`;
				}
			}
		};
		walk("");
		return files;
	}

	it("an upgrade with no version change leaves every file init wrote byte-identical, no mode changed", () => {
		const { dir } = initialised("A");
		const before = snapshot(dir);
		const lines = upgradeAfterInit(dir);
		expect(snapshot(dir)).toEqual(before);
		expect(lines.filter((l) => /^(wrote|rewrote|repaired) /.test(l))).toEqual(
			[],
		);
	});

	it("syncs an init-made adopter's labels through the tracker its origin derives, none being declared (#1484)", () => {
		const { dir, git } = repo();
		git("remote", "add", "origin", "https://github.com/acme/widgets.git");
		expect(init(dir, "--founder", "A", "--no-tracker").status).toBe(0);
		expect(
			"tracker" in
				JSON.parse(
					fs.readFileSync(path.join(dir, ".claude/workflow-core.json"), "utf8"),
				),
		).toBe(false);
		const calls: string[] = [];
		const labels = {
			list: (slug: string) => {
				calls.push(`list ${slug}`);
				return [];
			},
			create: (slug: string) => {
				calls.push(`create ${slug}`);
			},
		};
		upgradeAfterInit(dir, labels);
		expect(calls[0]).toBe("list acme/widgets");
		expect(calls).toContain("create acme/widgets");
	});

	it("keeps an adopter's own hook under a shipped name through init and upgrade, saying so each time", () => {
		const { dir } = repo();
		const own = "#!/bin/sh\necho the adopter's own\n";
		fs.mkdirSync(path.join(dir, ".husky"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".husky", HOOKS[0]), own);
		const skip = `skipped .husky/${HOOKS[0]} — the adopter's own hook`;
		const r = init(dir, "--founder", "A", "--no-tracker");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(skip);
		const lines = upgradeAfterInit(dir);
		expect(lines.join("\n")).toContain(skip);
		expect(fs.readFileSync(path.join(dir, ".husky", HOOKS[0]), "utf8")).toBe(
			own,
		);
	});
});

describe("where a url pin's hooks and rules file run from (#736)", () => {
	function pinEnv() {
		const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-config-"));
		made.push(configDir);
		const env: NodeJS.ProcessEnv = {
			...buildEnvSkippingPypdfProbe(),
			CLAUDE_CONFIG_DIR: configDir,
		};
		delete env.CLAUDE_PLUGIN_ROOT;
		delete env.CLAUDE_PROJECT_DIR;
		return { configDir, env };
	}
	const bare = (env: NodeJS.ProcessEnv, dir: string, ...args: string[]) =>
		adoptWith(["--root", dir, "--founder", "A", "--no-tracker", ...args], {
			cwd: dir,
			env,
		});
	function cacheCopy(configDir: string, version: string) {
		const at = installPathFor(
			configDir,
			"workflow-core",
			"workflow-core",
			version,
		);
		fs.mkdirSync(at, { recursive: true });
		for (const entry of fs.readdirSync(CORE))
			fs.symlinkSync(path.join(CORE, entry), path.join(at, entry));
		return at;
	}
	const installRow = (configDir: string, dir: string, installPath: string) =>
		fs.writeFileSync(
			path.join(configDir, "plugins/installed_plugins.json"),
			JSON.stringify({
				version: 2,
				plugins: {
					"workflow-core@workflow-core": [
						{
							scope: "project",
							projectPath: dir,
							installPath,
							version: "1.2.3",
						},
					],
				},
			}),
		);
	const hooks = (dir: string) =>
		HOOKS.map((h) => fs.readFileSync(path.join(dir, ".husky", h), "utf8"));
	const readRules = (dir: string) =>
		fs.readFileSync(path.join(dir, ".claude/workflow-core.md"), "utf8");

	it("runs the rules file from this repo's install row, not the code running, and writes hook shims naming neither", () => {
		const { dir } = repo();
		const { configDir, env } = pinEnv();
		const installPath = cacheCopy(configDir, "1.2.3");
		installRow(configDir, dir, installPath);
		const r = bare(
			env,
			dir,
			"--no-plugin-install",
			"--marketplace-ref",
			"v1.2.3",
		);
		expect(r.status, r.stderr).toBe(0);
		expect(readRules(dir)).toContain(
			`\`${installPath}/scripts/bg-run.sh check <name>\``,
		);
		expect(readRules(dir)).not.toContain(`${CORE}/scripts/`);
		expect(hooks(dir)).toEqual(HOOKS.map((h) => renderHookShim(h)));
	});

	it("renders the install's real path where the row names it through another seat's symlinked plugins dir (#5140)", () => {
		const { dir } = repo();
		const { configDir, env } = pinEnv();
		const installPath = cacheCopy(configDir, "1.2.3");
		const seat = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-seat-"));
		made.push(seat);
		fs.symlinkSync(path.join(configDir, "plugins"), path.join(seat, "plugins"));
		installRow(
			configDir,
			dir,
			path.join(seat, path.relative(configDir, installPath)),
		);
		const r = bare(
			env,
			dir,
			"--no-plugin-install",
			"--marketplace-ref",
			"v1.2.3",
		);
		expect(r.status, r.stderr).toBe(0);
		const reference = fs.readFileSync(
			path.join(dir, ".claude/workflow-core.reference.md"),
			"utf8",
		);
		for (const text of [readRules(dir), reference]) {
			expect(text).toContain(`${installPath}/scripts/`);
			expect(text).not.toContain(seat);
		}
	});

	it("falls back to the code running only with no install row, warning that it is off the pin", () => {
		const { dir } = repo();
		const { env } = pinEnv();
		const r = bare(
			env,
			dir,
			"--no-plugin-install",
			"--marketplace-ref",
			"v9.9.9",
		);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(
			`WARNING the hooks and rules file run from ${CORE}, a checkout whose HEAD is not v9.9.9, since no install row names this repo`,
		);
		expect(hooks(dir)).toEqual(HOOKS.map((h) => renderHookShim(h)));
	});

	it("takes a --plugin-root the install creates, versioned by the pin until it exists", () => {
		const { dir } = repo();
		const { configDir, env } = pinEnv();
		const at = installPathFor(
			configDir,
			"workflow-core",
			"workflow-core",
			"7.8.0",
		);
		const claude = fakeClaude({ install: { version: "7.8.0", place: CORE } });
		const r = bare(
			{ ...env, WFC_CLAUDE_BIN: claude },
			dir,
			"--plugin-root",
			at,
			"--modules",
			"roadmap",
			"--marketplace-ref",
			"v7.8.0",
		);
		expect(r.status, r.stderr).toBe(0);
		expect(
			JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/workflow-core.json"), "utf8"),
			).roadmapMajorPin,
		).toBe(7);
		expect(hooks(dir)).toEqual(HOOKS.map((h) => renderHookShim(h)));
	});

	it("runs from CLAUDE_PLUGIN_ROOT where no --plugin-root is given, as the program", () => {
		const { dir } = repo();
		const { env } = pinEnv();
		// #5433
		const link = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "adopter-root-")),
			"plugin",
		);
		made.push(path.dirname(link));
		fs.mkdirSync(link);
		for (const entry of fs.readdirSync(CORE))
			fs.symlinkSync(path.join(CORE, entry), path.join(link, entry));
		const r = runInProcess(
			SCRIPT,
			["--root", dir, "--founder", "A", "--no-tracker", "--no-plugin-install"],
			{ cwd: dir, env: { ...env, CLAUDE_PLUGIN_ROOT: link } },
		);
		expect(r.status, r.stderr).toBe(0);
		expect(readRules(dir)).toContain(
			`\`${fs.realpathSync(link)}/scripts/bg-run.sh check <name>\``,
		);
		expect(
			JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"),
			).extraKnownMarketplaces["workflow-core"].source,
		).toEqual({ source: "directory", path: link });
	});

	it("refuses a --plugin-root that still does not exist once the install is past, naming the path and the way out, and writes no hooks", () => {
		const { dir } = repo();
		const { configDir, env } = pinEnv();
		const at = path.join(configDir, "absent");
		const r = bare(
			env,
			dir,
			"--plugin-root",
			at,
			"--no-plugin-install",
			"--marketplace-ref",
			"v1.2.3",
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`the plugin root ${at} does not exist, so the hooks and rules file would run nothing — install the plugin there, then re-run`,
		);
		expect(fs.existsSync(path.join(dir, ".husky"))).toBe(false);
	});
});
