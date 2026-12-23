// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	flattenHooks,
	isCoreRoot,
	isToolCovered,
	MatcherError,
	ownHooksFile,
	readHostHookSources,
	readOwnHookSources,
	readOwnHooks,
	readRunningHooks,
	SELF_PLUGIN_HOOKS,
	selfPluginSetup,
} from "./core-hooks.js";
import { defineTemplate } from "./git-fixture.ts";

const CANARY = path.resolve(__dirname, "..", "self-plugin-canary.sh");

const buildStop = (script: string) => ({
	Stop: [{ hooks: [{ type: "command", command: script }] }],
});

function write(root: string, rel: string, data: unknown) {
	fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
	fs.writeFileSync(
		path.join(root, rel),
		typeof data === "string" ? data : JSON.stringify(data),
	);
}

function git(root: string, ...args: string[]) {
	execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
}

function initRepo(root: string, ...initArgs: string[]) {
	git(root, "init", "-q", ...initArgs);
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "test");
}

const configuredRepo = defineTemplate({
	configured: (root) => initRepo(root),
	committed: (root) => {
		initRepo(root);
		git(root, "commit", "-q", "--allow-empty", "--no-verify", "-m", "init");
	},
});

let core: string;
let host: string;
beforeEach(() => {
	core = fs.mkdtempSync(path.join(os.tmpdir(), "core-hooks-core-"));
	host = fs.mkdtempSync(path.join(os.tmpdir(), "core-hooks-host-"));
});
afterEach(() => {
	fs.rmSync(core, { recursive: true, force: true });
	fs.rmSync(host, { recursive: true, force: true });
});

describe("readRunningHooks at the core's own checkout", () => {
	it("reads the self-plugin's file then the settings' canary, not the plugin render (#2473)", () => {
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		write(core, ".claude/settings.json", { hooks: buildStop("canary.sh") });
		write(core, "hooks/hooks.json", { hooks: buildStop("render.sh") });
		expect(readRunningHooks(core, { core })).toEqual({
			Stop: [...buildStop("self.sh").Stop, ...buildStop("canary.sh").Stop],
		});
	});

	it("reads the settings at the same revision as the self-plugin's file", () => {
		configuredRepo.instantiate(core, "configured");
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		write(core, ".claude/settings.json", { hooks: buildStop("committed.sh") });
		git(core, "add", "-A");
		git(core, "commit", "-qm", "first");
		write(core, ".claude/settings.json", { hooks: buildStop("disk.sh") });
		expect(readRunningHooks(core, { core, rev: "HEAD" })).toEqual({
			Stop: [...buildStop("self.sh").Stop, ...buildStop("committed.sh").Stop],
		});
	});

	it("reads the file at a revision, and the index under an empty revision", () => {
		configuredRepo.instantiate(core, "configured");
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("first.sh") });
		git(core, "add", "-A");
		git(core, "commit", "-qm", "first");
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("second.sh") });
		git(core, "add", "-A");
		git(core, "commit", "-qm", "second");
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("staged.sh") });
		git(core, "add", "-A");
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("disk.sh") });

		expect(readRunningHooks(core, { core, rev: "HEAD~1" })).toEqual(
			buildStop("first.sh"),
		);
		expect(readRunningHooks(core, { core, rev: "HEAD" })).toEqual(
			buildStop("second.sh"),
		);
		expect(readRunningHooks(core, { core, rev: "" })).toEqual(
			buildStop("staged.sh"),
		);
		expect(readRunningHooks(core, { core })).toEqual(buildStop("disk.sh"));
	});

	it("throws naming the file where it is absent, on disk or at a revision", () => {
		expect(() => readRunningHooks(core, { core })).toThrow(
			`${SELF_PLUGIN_HOOKS} cannot be read at ${core}`,
		);
		configuredRepo.instantiate(core, "configured");
		write(core, "a", "a");
		git(core, "add", "-A");
		git(core, "commit", "-qm", "a");
		expect(() => readRunningHooks(core, { core, rev: "HEAD" })).toThrow(
			`${SELF_PLUGIN_HOOKS} cannot be read at HEAD in ${core}`,
		);
	});

	it("throws where the file is not JSON or carries no hooks object", () => {
		write(core, SELF_PLUGIN_HOOKS, "not json");
		expect(() => readRunningHooks(core, { core })).toThrow("is not valid JSON");
		write(core, SELF_PLUGIN_HOOKS, { hooks: [] });
		expect(() => readRunningHooks(core, { core })).toThrow(
			"carries no hooks object",
		);
	});
});

describe("readRunningHooks at an adopter host", () => {
	it("merges the host's settings with the plugin's file, settings first", () => {
		write(host, ".claude/settings.json", { hooks: buildStop("host.sh") });
		write(core, "hooks/hooks.json", { hooks: buildStop("plugin.sh") });
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		expect(readRunningHooks(host, { core })).toEqual({
			Stop: [...buildStop("host.sh").Stop, ...buildStop("plugin.sh").Stop],
		});
	});

	it("names an absent settings file on stderr, and says nothing under quiet (#2462)", () => {
		write(core, "hooks/hooks.json", { hooks: buildStop("plugin.sh") });
		const written = vi
			.spyOn(fs, "writeSync")
			.mockImplementation((_fd, data) => Buffer.byteLength(data as string));
		try {
			expect(readRunningHooks(host, { core, quiet: true })).toEqual(
				buildStop("plugin.sh"),
			);
			expect(written).not.toHaveBeenCalled();
			readRunningHooks(host, { core });
			expect(
				written.mock.calls.map(([fd, data]) => [fd, String(data)]),
			).toEqual([
				[
					2,
					`⚠ ${path.join(host, ".claude", "settings.json")} is absent — it registers no hook here.\n`,
				],
			]);
		} finally {
			written.mockRestore();
		}
	});

	it("refuses a revision, which no caller reads an adopter at", () => {
		configuredRepo.instantiate(host, "configured");
		write(host, ".claude/settings.json", { hooks: buildStop("host.sh") });
		git(host, "add", "-A");
		git(host, "commit", "-qm", "first");
		expect(() => readRunningHooks(host, { core, rev: "HEAD" })).toThrow(
			"is read from disk only",
		);
	});

	it("throws naming the file where one is not valid JSON", () => {
		write(core, "hooks/hooks.json", "not json");
		expect(() => readRunningHooks(host, { core })).toThrow(
			`${path.join(core, "hooks", "hooks.json")} is not valid JSON`,
		);
	});
});

describe("ownHooks, the hooks a repo registers itself (#2442)", () => {
	it("reads the self-plugin's file then the settings' canary at the core, at a revision too (#2572)", () => {
		configuredRepo.instantiate(core, "configured");
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("committed.sh") });
		write(core, ".claude/settings.json", { hooks: buildStop("canary.sh") });
		git(core, "add", "-A");
		git(core, "commit", "-qm", "first");
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("disk.sh") });
		write(core, ".claude/settings.json", { hooks: buildStop("settings.sh") });
		expect(ownHooksFile(core, { core })).toBe(SELF_PLUGIN_HOOKS);
		expect(readOwnHooks(core, { core })).toEqual({
			Stop: [...buildStop("disk.sh").Stop, ...buildStop("settings.sh").Stop],
		});
		expect(readOwnHooks(core, { core, rev: "HEAD" })).toEqual({
			Stop: [...buildStop("committed.sh").Stop, ...buildStop("canary.sh").Stop],
		});
	});

	it("reads an adopter's settings alone, leaving out the plugin's file", () => {
		write(host, ".claude/settings.json", { hooks: buildStop("host.sh") });
		write(core, "hooks/hooks.json", { hooks: buildStop("plugin.sh") });
		expect(ownHooksFile(host, { core })).toBe(".claude/settings.json");
		expect(readOwnHooks(host, { core })).toEqual(buildStop("host.sh"));
	});

	it("reads an adopter's settings at a revision", () => {
		configuredRepo.instantiate(host, "configured");
		write(host, ".claude/settings.json", { hooks: buildStop("committed.sh") });
		git(host, "add", "-A");
		git(host, "commit", "-qm", "first");
		write(host, ".claude/settings.json", { hooks: buildStop("disk.sh") });
		expect(readOwnHooks(host, { core, rev: "HEAD" })).toEqual(
			buildStop("committed.sh"),
		);
	});

	it("answers null for an adopter's absent settings, and none for one with no hooks key", () => {
		expect(readOwnHooks(host, { core })).toBeNull();
		configuredRepo.instantiate(host, "configured");
		write(host, "a", "a");
		git(host, "add", "-A");
		git(host, "commit", "-qm", "a");
		expect(readOwnHooks(host, { core, rev: "HEAD" })).toBeNull();
		write(host, ".claude/settings.json", { permissions: {} });
		expect(readOwnHooks(host, { core })).toEqual({});
	});

	it("throws on an absent self-plugin file at the core, and a malformed file anywhere", () => {
		expect(() => readOwnHooks(core, { core })).toThrow(
			`${SELF_PLUGIN_HOOKS} cannot be read at ${core}`,
		);
		write(host, ".claude/settings.json", "not json");
		expect(() => readOwnHooks(host, { core })).toThrow("is not valid JSON");
		write(host, ".claude/settings.json", { hooks: [] });
		expect(() => readOwnHooks(host, { core })).toThrow(
			"carries no hooks object",
		);
		write(host, ".claude/settings.json", { hooks: { Stop: { hooks: [] } } });
		expect(() => readOwnHooks(host, { core })).toThrow(
			"its Stop hooks are not a list",
		);
		write(host, ".claude/settings.json", { hooks: { Stop: [{ matcher: 7 }] } });
		expect(() => readOwnHooks(host, { core })).toThrow(
			"its Stop hooks are not hook groups",
		);
	});

	it("names the file each of its hooks is in: the self-plugin's then the settings' at the core (#2572)", () => {
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		write(core, ".claude/settings.json", { hooks: buildStop("canary.sh") });
		write(host, ".claude/settings.json", { hooks: buildStop("host.sh") });
		expect(readOwnHookSources(core, { core })).toEqual([
			{
				file: path.join(core, SELF_PLUGIN_HOOKS),
				settings: { hooks: buildStop("self.sh") },
			},
			{
				file: path.join(core, ".claude/settings.json"),
				settings: { hooks: buildStop("canary.sh") },
			},
		]);
		expect(readOwnHookSources(host, { core })).toEqual([
			{
				file: path.join(host, ".claude/settings.json"),
				settings: { hooks: buildStop("host.sh") },
			},
		]);
	});
});

describe("a materialised core revision (#2445)", () => {
	it("is the core wherever its tree carries the self-plugin's file, on disk and at a revision", () => {
		write(host, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		write(host, ".claude/settings.json", { hooks: buildStop("settings.sh") });
		const both = {
			Stop: [...buildStop("self.sh").Stop, ...buildStop("settings.sh").Stop],
		};
		expect(ownHooksFile(host, { core })).toBe(SELF_PLUGIN_HOOKS);
		expect(readOwnHooks(host, { core })).toEqual(both);
		configuredRepo.instantiate(host, "configured");
		git(host, "add", "-A");
		git(host, "commit", "-qm", "first");
		write(host, SELF_PLUGIN_HOOKS, { hooks: buildStop("on-disk.sh") });
		expect(readOwnHooks(host, { core, rev: "HEAD" })).toEqual(both);
		expect(readRunningHooks(host, { core, rev: "HEAD" })).toEqual(both);
	});

	it("is an adopter at a revision that does not carry the file, though the disk does", () => {
		configuredRepo.instantiate(host, "configured");
		write(host, ".claude/settings.json", { hooks: buildStop("settings.sh") });
		git(host, "add", "-A");
		git(host, "commit", "-qm", "first");
		write(host, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		expect(ownHooksFile(host, { core, rev: "HEAD" })).toBe(
			".claude/settings.json",
		);
		expect(readOwnHooks(host, { core, rev: "HEAD" })).toEqual(
			buildStop("settings.sh"),
		);
	});

	it("is an adopter where the self-plugin's folder holds no hooks file (#2633)", () => {
		write(host, "self-plugin/.claude-plugin/marketplace.json", {});
		expect(isCoreRoot(host, { core })).toBe(false);
		write(host, SELF_PLUGIN_HOOKS, { hooks: {} });
		expect(isCoreRoot(host, { core })).toBe(true);
	});

	it("throws on a revision git cannot show, never reading it as an adopter", () => {
		configuredRepo.instantiate(host, "configured");
		write(host, ".claude/settings.json", { hooks: buildStop("settings.sh") });
		git(host, "add", "-A");
		git(host, "commit", "-qm", "first");
		expect(() => readOwnHooks(host, { core, rev: "no-such-rev" })).toThrow(
			/no-such-rev/,
		);
	});
});

describe("readHostHookSources, the files registering a host's hooks (#2444)", () => {
	it("answers the self-plugin's file then the settings at the core, never the plugin's (#2473)", () => {
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		write(core, ".claude/settings.json", { hooks: buildStop("canary.sh") });
		write(core, "hooks/hooks.json", { hooks: buildStop("plugin.sh") });
		expect(readHostHookSources(core, { core })).toEqual([
			{
				file: path.join(core, SELF_PLUGIN_HOOKS),
				settings: { hooks: buildStop("self.sh") },
			},
			{
				file: path.join(core, ".claude", "settings.json"),
				settings: { hooks: buildStop("canary.sh") },
			},
		]);
	});

	it("answers an absent settings file at the core as registering nothing", () => {
		write(core, SELF_PLUGIN_HOOKS, { hooks: buildStop("self.sh") });
		expect(readHostHookSources(core, { core })[1]).toEqual({
			file: path.join(core, ".claude", "settings.json"),
			settings: null,
		});
	});

	it("answers an adopter's settings, then the plugin's hooks file", () => {
		write(host, ".claude/settings.json", { hooks: buildStop("host.sh") });
		write(core, "hooks/hooks.json", { hooks: buildStop("plugin.sh") });
		expect(readHostHookSources(host, { core })).toEqual([
			{
				file: path.join(host, ".claude", "settings.json"),
				settings: { hooks: buildStop("host.sh") },
			},
			{
				file: path.join(core, "hooks", "hooks.json"),
				settings: { hooks: buildStop("plugin.sh") },
			},
		]);
	});

	it("throws at a core with no self-plugin file, naming it", () => {
		expect(() => readHostHookSources(core, { core })).toThrow(
			`${SELF_PLUGIN_HOOKS} cannot be read`,
		);
	});
});

describe("the core's own checkout", () => {
	it("is named through a symlink", () => {
		const link = `${host}-link`;
		fs.symlinkSync(core, link);
		try {
			expect(ownHooksFile(link, { core })).toBe(SELF_PLUGIN_HOOKS);
			expect(ownHooksFile(host, { core })).toBe(".claude/settings.json");
		} finally {
			fs.rmSync(link);
		}
	});
});

describe("selfPluginSetup (#2461)", () => {
	const Placeholder = "<absolute path to the main checkout>";

	function checkout(name: string) {
		return configuredRepo.instantiate(
			path.join(fs.realpathSync(host), name),
			"committed",
		);
	}

	function worktreeOf(main: string) {
		const at = path.join(main, ".claude", "worktrees", "wt");
		git(main, "worktree", "add", "-q", at);
		return at;
	}

	function args(command: string) {
		return execFileSync(
			"bash",
			["-c", `set -- ${command}; printf '%s\\0' "$@"`],
			{ encoding: "utf8" },
		)
			.split("\0")
			.slice(0, -1);
	}

	it("names the main checkout from a worktree, as one argument", () => {
		const main = checkout("the founder's checkout");
		expect(args(selfPluginSetup(worktreeOf(main)))).toEqual([
			"claude",
			"plugin",
			"marketplace",
			"add",
			`${main}/self-plugin`,
			"--scope",
			"user",
		]);
	});

	it("carries the placeholder where the root is no git checkout", () => {
		expect(selfPluginSetup(host)).toBe(
			`claude plugin marketplace add '${Placeholder}/self-plugin' --scope user`,
		);
	});

	it.each([
		["the main checkout", () => checkout("main")],
		["a worktree", () => worktreeOf(checkout("main"))],
		[
			"a checkout whose common dir is not named .git",
			() => {
				const at = path.join(fs.realpathSync(host), "sep");
				fs.mkdirSync(at);
				initRepo(at, "--separate-git-dir", path.join(host, "sep.git"));
				return at;
			},
		],
		[
			"a checkout whose path holds an apostrophe",
			() => checkout("the founder's checkout"),
		],
		["no git checkout", () => host],
	])("is the line the canary prints from %s", (_, rootOf) => {
		const root = rootOf();
		const r = spawnSync(CANARY, [], {
			encoding: "utf8",
			input: JSON.stringify({ session_id: "no-marker", tool_name: "Bash" }),
			env: { ...process.env, CLAUDE_PROJECT_DIR: root },
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`\n! ${selfPluginSetup(root)}\n`);
	});
});

describe("isToolCovered, the one reading of a hook matcher (#4914)", () => {
	it.each([
		["absent", undefined],
		["empty", ""],
		["a star", "*"],
	])(
		"covers every tool where the matcher is %s, as Claude Code reads it",
		(_, matcher) => {
			expect(isToolCovered(matcher, "Read")).toBe(true);
			expect(isToolCovered(matcher, "mcp__x__y")).toBe(true);
		},
	);

	it("anchors a tool name whole, so Write does not answer for WriteFile", () => {
		expect(isToolCovered("Write", "Write")).toBe(true);
		expect(isToolCovered("Write", "WriteFile")).toBe(false);
	});

	it("covers each tool of an alternation and none beside them", () => {
		expect(isToolCovered("Bash|Read", "Read")).toBe(true);
		expect(isToolCovered("Bash|Read", "Bash")).toBe(true);
		expect(isToolCovered("Bash|Read", "BashOutput")).toBe(false);
	});

	it("reads a comma as it reads a bar, with space round either", () => {
		expect(isToolCovered("Edit, Write", "Write")).toBe(true);
		expect(isToolCovered("Edit | Write", "Edit")).toBe(true);
		expect(isToolCovered("Edit, Write", "Read")).toBe(false);
	});

	it("reads any other matcher as an unanchored regexp", () => {
		expect(isToolCovered("^(?!compact$)", "startup")).toBe(true);
		expect(isToolCovered("^(?!compact$)", "compact")).toBe(false);
		expect(isToolCovered("mcp__x__.*", "mcp__x__y")).toBe(true);
		expect(isToolCovered("^Note", "NotebookEdit")).toBe(true);
	});

	it("throws a MatcherError naming a matcher that is not a valid regex", () => {
		expect(() => isToolCovered("Bash|(", "Bash")).toThrow(MatcherError);
		expect(() => isToolCovered("Bash|(", "Bash")).toThrow(
			/^the matcher "Bash\|\(" is not a valid regular expression/,
		);
	});
});

describe("flattenHooks", () => {
	it("gives one entry per command, keeping every field it carries", () => {
		expect(
			flattenHooks({
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [
							{ type: "command", command: "a.sh", if: "Bash(git *)" },
							{
								type: "command",
								command: "node",
								args: ["b.js"],
								timeout: 5,
								async: true,
							},
						],
					},
				],
				Stop: [{ hooks: [{ type: "command", command: "c.sh" }] }],
			}),
		).toEqual([
			{
				event: "PreToolUse",
				matcher: "Bash",
				type: "command",
				command: "a.sh",
				if: "Bash(git *)",
			},
			{
				event: "PreToolUse",
				matcher: "Bash",
				type: "command",
				command: "node",
				args: ["b.js"],
				timeout: 5,
				async: true,
			},
			{ event: "Stop", type: "command", command: "c.sh" },
		]);
	});
});

describe("readHostHookSources at an adopter host (#2297)", () => {
	beforeEach(() => fs.mkdirSync(path.join(core, "hooks")));

	it("reads the host's settings, then the plugin's hooks, an absent one as null", () => {
		fs.writeFileSync(
			path.join(core, "hooks", "hooks.json"),
			JSON.stringify({ hooks: { Stop: [] } }),
		);
		expect(readHostHookSources(host, { core })).toEqual([
			{ file: path.join(host, ".claude", "settings.json"), settings: null },
			{
				file: path.join(core, "hooks", "hooks.json"),
				settings: { hooks: { Stop: [] } },
			},
		]);
	});

	it("throws naming the file where one is not valid JSON", () => {
		const file = path.join(core, "hooks", "hooks.json");
		fs.writeFileSync(file, "not json");
		expect(() => readHostHookSources(host, { core })).toThrow(
			`${file} is not valid JSON`,
		);
	});

	it("throws naming the file where one cannot be read", () => {
		const file = path.join(host, ".claude", "settings.json");
		fs.mkdirSync(file, { recursive: true });
		expect(() => readHostHookSources(host, { core })).toThrow(
			`${file} cannot be read`,
		);
	});
});
