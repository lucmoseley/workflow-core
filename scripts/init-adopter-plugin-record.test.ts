// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	adoptWith,
	buildEnvSkippingPypdfProbe,
	CORE,
	fakeClaude,
	init,
	initIn,
	made,
	repo,
} from "./init-adopter-fixture.ts";
import { defineTemplate } from "./lib/git-fixture.ts";

describe("init in a fresh repository", () => {
	describe("recording the installed plugin commit (#108)", () => {
		const ancestorRepo = defineTemplate((root) => {
			const git = (...args: string[]) =>
				execFileSync("git", args, { cwd: root, encoding: "utf8" });
			git("init", "-q", "-b", "main", ".");
			git("config", "user.email", "fixture@example.invalid");
			git("config", "user.name", "Adopter Fixture");
			fs.writeFileSync(path.join(root, "f"), "1");
			git("add", "f");
			git("commit", "-q", "-m", "seed");
		});

		it("directory-source run records the plugin root's HEAD sha and dirty flag", () => {
			const { dir } = repo();
			const r = init(dir, "--founder", "A", "--no-tracker", "--dry-run");
			expect(r.status).toBe(0);
			const headSha = execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: CORE,
				encoding: "utf8",
			}).trim();
			const dirty =
				execFileSync("git", ["status", "--porcelain"], {
					cwd: CORE,
					encoding: "utf8",
				}).trim().length > 0;
			const expected = `directory source, HEAD ${headSha}${dirty ? " (dirty)" : ""}`;
			expect(r.stdout).toContain(`record   ${expected}`);
		});

		it("writes walkedTo at the plugin's own bootstrap version for a directory-sourced install (#252)", () => {
			const { dir } = repo();
			const r = init(dir, "--founder", "A", "--no-tracker");
			expect(r.status).toBe(0);
			const plugin = JSON.parse(
				fs.readFileSync(path.join(CORE, ".claude-plugin/plugin.json"), "utf8"),
			);
			const config = JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/workflow-core.json"), "utf8"),
			);
			expect(config.walkedTo).toBe(`v${plugin.version}`);
		});

		const readWalkedToAfterInit = (ref: string) => {
			const { dir } = repo();
			const configDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-config-"),
			);
			made.push(configDir);
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--no-plugin-install",
					"--marketplace-ref",
					ref,
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						CLAUDE_CONFIG_DIR: configDir,
					},
				},
			);
			expect(r.status).toBe(0);
			const config = JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/workflow-core.json"), "utf8"),
			);
			return config.walkedTo;
		};

		it.each(["v1.1.0", "1.1.0"])(
			"records walkedTo at the tag a url-sourced install's ref %s names, not the running core's version (#8730)",
			(ref) => {
				expect(readWalkedToAfterInit(ref)).toBe("v1.1.0");
			},
		);

		it.each(["main", "0123456789abcdef0123456789abcdef01234567"])(
			"records no walkedTo for a url-sourced install at ref %s, which names no version (#8730)",
			(ref) => {
				expect(readWalkedToAfterInit(ref)).toBeUndefined();
			},
		);

		it("url-source run records its ref, claiming no resolved sha before install runs", () => {
			const { dir } = repo();
			const configDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-config-"),
			);
			made.push(configDir);
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--no-plugin-install",
					"--marketplace-ref",
					"v1.1.0",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						CLAUDE_CONFIG_DIR: configDir,
					},
				},
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"record   url source, ref v1.1.0 (sha unknown)",
			);
			const rules = fs.readFileSync(
				path.join(dir, ".claude/workflow-core.reference.md"),
				"utf8",
			);
			expect(rules).toContain("url source, ref v1.1.0 (sha unknown)");
		});

		it("records 'no git' rather than failing where the plugin root carries none", () => {
			const { dir } = repo();
			const bareRoot = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-nogit-"));
			made.push(bareRoot);
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					bareRoot,
					"--founder",
					"A",
					"--no-tracker",
					"--dry-run",
				],
				{ cwd: dir, env: buildEnvSkippingPypdfProbe() },
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"record   directory source, no readable git at the plugin root",
			);
		});

		it("doesn't misattribute an ancestor checkout's HEAD to a nested plugin root with none of its own", () => {
			const { dir } = repo();
			const ancestorRoot = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-ancestor-"),
			);
			made.push(ancestorRoot);
			ancestorRepo.instantiate(ancestorRoot);
			const nested = path.join(ancestorRoot, "a", "b");
			fs.mkdirSync(nested, { recursive: true });
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					nested,
					"--founder",
					"A",
					"--no-tracker",
					"--dry-run",
				],
				{ cwd: dir, env: buildEnvSkippingPypdfProbe() },
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"record   directory source, no readable git at the plugin root",
			);
		});

		it("resolves and records a url source's sha once install actually runs", () => {
			const { dir } = repo();
			// #108 #120
			const configDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-config-"),
			);
			made.push(configDir);
			fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
			const resolvedSha = "a".repeat(40);
			const claude = fakeClaude({
				log: path.join(dir, "claude-calls.log"),
				install: { version: "1.1.0", gitCommitSha: resolvedSha },
			});
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--marketplace-ref",
					"v1.1.0",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						WFC_CLAUDE_BIN: claude,
						CLAUDE_CONFIG_DIR: configDir,
					},
				},
			);
			expect(r.status).toBe(0);
			const expected = `url source, ref v1.1.0, HEAD ${resolvedSha}`;
			expect(r.stdout).toContain(`record   ${expected}`);
			const installedLine = r.stdout
				.split("\n")
				.find((l) => l.startsWith("installed "));
			expect(installedLine).toContain(resolvedSha);
			const rules = fs.readFileSync(
				path.join(dir, ".claude/workflow-core.reference.md"),
				"utf8",
			);
			expect(rules).toContain(expected);
			expect(rules).toContain("WFC_PLUGIN_ROOT");
		});

		it("--config-dir isolates the install from the calling session's own registry (#134)", () => {
			const { dir } = repo();
			const sessionRegistry = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-session-registry-"),
			);
			made.push(sessionRegistry);
			fs.mkdirSync(path.join(sessionRegistry, "plugins"), {
				recursive: true,
			});
			const sessionRegistryFile = path.join(
				sessionRegistry,
				"plugins",
				"installed_plugins.json",
			);
			const sessionBefore = JSON.stringify({
				version: 2,
				plugins: {
					"workflow-core@workflow-core": [{ gitCommitSha: "s".repeat(40) }],
				},
			});
			fs.writeFileSync(sessionRegistryFile, sessionBefore);

			const installConfigDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-config-"),
			);
			made.push(installConfigDir);
			fs.mkdirSync(path.join(installConfigDir, "plugins"), {
				recursive: true,
			});
			const resolvedSha = "c".repeat(40);
			const log = path.join(dir, "claude-calls.log");
			const claude = fakeClaude({
				log,
				logConfigDir: true,
				install: { version: "1.1.0", gitCommitSha: resolvedSha },
			});

			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--marketplace-ref",
					"v1.1.0",
					"--config-dir",
					installConfigDir,
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						WFC_CLAUDE_BIN: claude,
						CLAUDE_CONFIG_DIR: sessionRegistry,
					},
				},
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				`record   url source, ref v1.1.0, HEAD ${resolvedSha}`,
			);
			expect(fs.readFileSync(sessionRegistryFile, "utf8")).toBe(sessionBefore);
			const calls = fs.readFileSync(log, "utf8");
			expect(calls).toContain(installConfigDir);
			expect(calls).not.toContain(sessionRegistry);
		});

		it("still resolves a url source's sha under --no-plugin-install, once an earlier run installed it", () => {
			const { dir } = repo();
			const configDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-config-"),
			);
			made.push(configDir);
			fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
			const resolvedSha = "b".repeat(40);
			fs.writeFileSync(
				path.join(configDir, "plugins", "installed_plugins.json"),
				JSON.stringify({
					version: 2,
					plugins: {
						"workflow-core@workflow-core": [
							{
								projectPath: dir,
								installPath: "/installed",
								version: "1.1.0",
								gitCommitSha: resolvedSha,
							},
						],
					},
				}),
			);
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--no-plugin-install",
					"--marketplace-ref",
					"v1.1.0",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						CLAUDE_CONFIG_DIR: configDir,
					},
				},
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				`record   url source, ref v1.1.0, HEAD ${resolvedSha}`,
			);
		});

		describe("reading the install sha", () => {
			let configDir: string;
			const registry = (rows: object[]) =>
				fs.writeFileSync(
					path.join(configDir, "plugins", "installed_plugins.json"),
					JSON.stringify({
						version: 2,
						plugins: { "workflow-core@workflow-core": rows },
					}),
				);
			const record = (dir: string) =>
				initIn(
					{ ...buildEnvSkippingPypdfProbe(), CLAUDE_CONFIG_DIR: configDir },
					dir,
					"--founder",
					"A",
					"--no-tracker",
					"--marketplace-ref",
					"v1.1.0",
				);
			const buildRow = (projectPath: string, version: string, sha: string) => ({
				projectPath,
				installPath: "/installed",
				version,
				gitCommitSha: sha.repeat(40),
			});
			const reference = (dir: string) =>
				fs.readFileSync(
					path.join(dir, ".claude", "workflow-core.reference.md"),
					"utf8",
				);
			beforeEach(() => {
				configDir = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-config-"));
				made.push(configDir);
				fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
			});

			it("prefers this repo's row and takes no other release's (#955)", () => {
				let { dir } = repo();
				registry([
					buildRow(dir, "1.1.0", "a"),
					buildRow("/elsewhere", "1.1.0", "e"),
				]);
				let r = record(dir);
				expect(r.status, r.stderr).toBe(0);
				expect(r.stdout).toContain(
					`record   url source, ref v1.1.0, HEAD ${"a".repeat(40)}`,
				);
				expect(r.stdout).not.toContain("e".repeat(40));

				({ dir } = repo());
				registry([
					buildRow(dir, "1.0.0", "a"),
					buildRow("/elsewhere", "1.0.0", "e"),
				]);
				r = record(dir);
				expect(r.status, r.stderr).toBe(0);
				expect(r.stdout).toContain(
					"record   url source, ref v1.1.0 (sha unknown)",
				);
			});

			it("keeps, and prints, the sha a re-render's own file records for the ref (#5826)", () => {
				const { dir } = repo();
				registry([buildRow(dir, "1.1.0", "a")]);
				expect(record(dir).status).toBe(0);
				registry([buildRow(dir, "1.2.0", "n")]);
				const r = record(dir);
				expect(r.status, r.stderr).toBe(0);
				expect(r.stdout).toContain(
					`record   url source, ref v1.1.0, HEAD ${"a".repeat(40)}`,
				);
				expect(reference(dir)).toContain(
					`- url source, ref v1.1.0, HEAD ${"a".repeat(40)}`,
				);
			});
		});

		it("prints the same description on the `installed …` line", () => {
			const { dir } = repo();
			const log = path.join(dir, "claude-calls.log");
			const claude = fakeClaude({ log });
			const headSha = execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: CORE,
				encoding: "utf8",
			}).trim();
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						WFC_CLAUDE_BIN: claude,
					},
				},
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("installed workflow-core@workflow-core");
			const installedLine = r.stdout
				.split("\n")
				.find((l) => l.startsWith("installed "));
			expect(installedLine).toContain(headSha);
		});

		it("a re-run updates the record", () => {
			const { dir } = repo();
			expect(
				init(
					dir,
					"--founder",
					"A",
					"--no-tracker",
					"--no-plugin-install",
					"--marketplace-ref",
					"v1.0.0",
				).status,
			).toBe(0);
			expect(
				fs.readFileSync(
					path.join(dir, ".claude/workflow-core.reference.md"),
					"utf8",
				),
			).toContain("ref v1.0.0");
			expect(
				init(
					dir,
					"--founder",
					"A",
					"--no-tracker",
					"--no-plugin-install",
					"--marketplace-ref",
					"v2.0.0",
				).status,
			).toBe(0);
			const rules = fs.readFileSync(
				path.join(dir, ".claude/workflow-core.reference.md"),
				"utf8",
			);
			expect(rules).toContain("ref v2.0.0");
			expect(rules).not.toContain("ref v1.0.0");
		});

		it("writes nothing under --dry-run but still prints what it would record", () => {
			const { dir } = repo();
			const configDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-config-"),
			);
			made.push(configDir);
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--no-plugin-install",
					"--dry-run",
					"--marketplace-ref",
					"v1.1.0",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						CLAUDE_CONFIG_DIR: configDir,
					},
				},
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"record   url source, ref v1.1.0 (sha unknown)",
			);
			expect(fs.existsSync(path.join(dir, ".claude/workflow-core.md"))).toBe(
				false,
			);
		});
	});
});
