// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	adoptWith,
	buildEnvSkippingPypdfProbe,
	CORE,
	init,
	initialised,
	initProgram,
	made,
	repo,
	SCRIPT,
	SKELETON_PATHS,
	upgradeAfterInit,
} from "./init-adopter-fixture.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { initPaths } from "./lib/init-adopter-core.js";
import { runInProcess } from "./lib/run-in-process.js";
import { MODULES } from "./lib/workflow-core-config.js";

describe("the status script init seeds (#4151)", () => {
	it("is added to a package.json the repo holds, and its pathspec names the file", () => {
		const { dir } = repo();
		fs.writeFileSync(path.join(dir, "package.json"), '{\n\t"name": "a"\n}\n');
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status, r.stderr).toBe(0);
		expect(fs.readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
			'{\n\t"name": "a",\n\t"scripts": {\n\t\t"status": "node scripts/lib/resolve-core.js scripts/status-report.js"\n\t}\n}\n',
		);
		expect(r.stdout).toMatch(/git add -N .* package\.json/);
	});

	it("gives a repo with no package.json none", () => {
		const { dir } = repo();
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status, r.stderr).toBe(0);
		expect(fs.existsSync(path.join(dir, "package.json"))).toBe(false);
		expect(r.stdout).not.toMatch(/git add -N .* package\.json/);
	});
});

describe("the .gitignore init writes (#737)", () => {
	const checkIgnore = (dir: string, ...paths: string[]) =>
		spawnSync("git", ["check-ignore", "--stdin"], {
			cwd: dir,
			input: `${paths.join("\n")}\n`,
			encoding: "utf8",
		}).stdout;

	it("ignores private/, .claude/tmp/ and .claude/worktrees/ in an empty repo, and none of init's own paths", () => {
		const { dir } = repo();
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("wrote   .gitignore");
		expect(
			checkIgnore(
				dir,
				"private/x",
				".claude/tmp/markers/x",
				".claude/worktrees/x",
			),
		).toBe("private/x\n.claude/tmp/markers/x\n.claude/worktrees/x\n");
		expect(checkIgnore(dir, ...initPaths([...MODULES]))).toBe("");
	});

	it("keeps an existing file's lines and appends the block once across re-runs", () => {
		const { dir } = repo();
		const at = path.join(dir, ".gitignore");
		fs.writeFileSync(at, "dist/\n*.log\n");
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		const once = fs.readFileSync(at, "utf8");
		expect(once.startsWith("dist/\n*.log\n# workflow-core:begin\n")).toBe(true);
		const again = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(again.status).toBe(0);
		expect(again.stdout).not.toMatch(/^\S+ +\.gitignore\b/m);
		expect(fs.readFileSync(at, "utf8")).toBe(once);
	});
});

describe("a run refused before it writes anything (#743)", () => {
	const readTree = (dir: string) =>
		(fs.readdirSync(dir, { recursive: true }) as string[])
			.filter((p) => p !== ".git" && !p.startsWith(`.git${path.sep}`))
			.sort();

	function fakeCore() {
		const { dir } = repo();
		fs.mkdirSync(path.join(dir, ".claude-plugin"));
		fs.copyFileSync(
			path.join(CORE, ".claude-plugin", "marketplace.json"),
			path.join(dir, ".claude-plugin", "marketplace.json"),
		);
		return dir;
	}

	it("prints the usage line for --help and exits 0", () => {
		const { dir } = repo();
		const r = initProgram(
			dir,
			"--founder",
			"A Founder",
			"--no-tracker",
			"--help",
		);
		expect(r.status).toBe(0);
		const usage = `usage: node ${coreFile("scripts/init-adopter.js")} `;
		expect(r.stdout.slice(0, usage.length)).toBe(usage);
		expect(readTree(dir)).toEqual([]);
	});

	it("refuses an unknown flag with the usage line, exit 2", () => {
		const { dir } = repo();
		const r = initProgram(
			dir,
			"--founder",
			"A Founder",
			"--no-tracker",
			"--no-such-flag",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain('unknown flag "--no-such-flag"');
		expect(r.stderr).toContain(
			`usage: node ${coreFile("scripts/init-adopter.js")}`,
		);
		expect(readTree(dir)).toEqual([]);
	});

	it("refuses a bare flag given a value rather than reading it as one, naming the value", () => {
		const { dir } = repo();
		const r = init(
			dir,
			"--founder",
			"A Founder",
			"--no-tracker",
			"--dry-run",
			"x",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain('unexpected argument "x"');
	});

	it("refuses to adopt the core's own checkout, run from inside it, leaving the checkout untouched", () => {
		const dir = fakeCore();
		const before = readTree(dir);
		const r = runInProcess(
			SCRIPT,
			["--founder", "A Founder", "--no-tracker", "--no-plugin-install"],
			{
				cwd: dir,
				env: { ...buildEnvSkippingPypdfProbe(), CLAUDE_PROJECT_DIR: dir },
			},
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("plugin's own checkout");
		expect(readTree(dir)).toEqual(before);
	});

	it("refuses the core's checkout while installing another plugin, leaving the checkout untouched", () => {
		const dir = fakeCore();
		const before = readTree(dir);
		const { dir: other } = repo();
		fs.mkdirSync(path.join(other, ".claude-plugin"));
		for (const [file, body] of [
			["marketplace.json", { name: "other" }],
			["plugin.json", { name: "other", version: "1.0.0" }],
		] as const)
			fs.writeFileSync(
				path.join(other, ".claude-plugin", file),
				JSON.stringify(body),
			);
		const r = adoptWith(
			[
				"--root",
				dir,
				"--plugin-root",
				other,
				"--marketplace",
				"other",
				"--founder",
				"A Founder",
				"--no-tracker",
				"--no-plugin-install",
			],
			{ cwd: dir },
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("plugin's own checkout");
		expect(readTree(dir)).toEqual(before);
	});

	it("refuses a root that is the plugin root, manifest or none, writing nothing", () => {
		const { dir } = repo();
		const link = path.join(os.tmpdir(), `adopter-link-${process.pid}`);
		fs.rmSync(link, { force: true });
		fs.symlinkSync(dir, link);
		made.push(link);
		const r = adoptWith(
			[
				"--root",
				dir,
				"--plugin-root",
				link,
				"--founder",
				"A Founder",
				"--no-tracker",
				"--no-plugin-install",
			],
			{ cwd: dir },
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("plugin's own checkout");
		expect(readTree(dir)).toEqual([]);
	});
});

describe("the host registries (#1456)", () => {
	const registries = [
		".claude/registrations.json",
		".claude/guard-fire-needles.json",
	];

	function guardDenies(dir: string, command: string): boolean {
		const { stdout: out } = runInProcess(
			path.join(CORE, "scripts/guard-dispatch.js"),
			["--only", "guard-registry-atomicity"],
			{
				cwd: dir,
				stdin: JSON.stringify({
					hook_event_name: "PreToolUse",
					tool_name: "Bash",
					tool_input: { command },
				}),
				env: {
					...buildEnvSkippingPypdfProbe(),
					CLAUDE_PROJECT_DIR: dir,
					CLAUDE_CONFIG_DIR: path.join(dir, ".git", "fixture-config"),
				},
			},
		);
		return out.includes('"permissionDecision":"deny"');
	}

	it("init seeds both empty, the checker finds nothing unregistered, and the guard allows the first commit", () => {
		const { dir } = initialised("A");
		const registry = JSON.parse(
			fs.readFileSync(path.join(dir, registries[0]), "utf8"),
		);
		expect(registry).toMatchObject({
			hooks: [],
			registeredElsewhere: {},
			calledElsewhere: {},
		});
		expect(
			JSON.parse(fs.readFileSync(path.join(dir, registries[1]), "utf8")).guards,
		).toEqual({});
		const check = runInProcess(
			path.join(CORE, "scripts/check-registrations.js"),
			["--root", dir],
			{ cwd: dir },
		);
		expect(check.stderr).toMatch(/^OK: /m);
		expect(check.status).toBe(0);
		execFileSync("git", ["add", "-N", ...SKELETON_PATHS], { cwd: dir });
		expect(
			guardDenies(dir, `git commit -m "start" -- ${SKELETON_PATHS.join(" ")}`),
		).toBe(false);
	});

	it("upgrade seeds an adopter that lacks them, and leaves a filled one alone", () => {
		const { dir } = initialised("A");
		fs.rmSync(path.join(dir, registries[0]));
		const filled = '{"guards": {"x.sh": {"needles": []}}}\n';
		fs.writeFileSync(path.join(dir, registries[1]), filled);
		const lines = upgradeAfterInit(dir);
		expect(lines).toContain(`wrote   ${registries[0]}`);
		expect(fs.existsSync(path.join(dir, registries[0]))).toBe(true);
		expect(fs.readFileSync(path.join(dir, registries[1]), "utf8")).toBe(filled);
	});
});
