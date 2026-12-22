// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { orFallback } from "./lib/caught.js";
import { MAIN_SCRIPTS } from "./lib/core-hooks-testkit.ts";
import {
	dir,
	plugin,
	repo,
	run,
	runWithEnv,
	transcript,
} from "./lib/hook-liveness-testkit.ts";
import { projectScript } from "./lib/shell-expansion-testkit.ts";

function settings(commands: Array<string | Record<string, unknown>>) {
	const at = path.join(repo, ".claude", "settings.json");
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(
		at,
		JSON.stringify({
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: commands.map((c) =>
							typeof c === "string" ? { command: c } : c,
						),
					},
				],
			},
		}),
	);
	return at;
}

function script(name: string, { executable = true } = {}) {
	const at = path.join(repo, "scripts", name);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, "#!/bin/sh\nexit 0\n");
	fs.chmodSync(at, executable ? 0o755 : 0o644);
	return at;
}

function enablePlugin(key: string) {
	const at = path.join(repo, ".claude", "settings.json");
	const doc: Record<string, unknown> = orFallback(
		() => JSON.parse(fs.readFileSync(at, "utf8")),
		{},
	);
	doc.enabledPlugins = {
		...(doc.enabledPlugins as Record<string, unknown> | undefined),
		[key]: true,
	};
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, JSON.stringify(doc));
}

function directoryMarketplace(cfg: string, marketplace: string, at: string) {
	const known = path.join(cfg, "plugins", "known_marketplaces.json");
	const doc: Record<string, unknown> = orFallback(
		() => JSON.parse(fs.readFileSync(known, "utf8")),
		{},
	);
	doc[marketplace] = {
		source: { source: "directory", path: at },
		installLocation: at,
	};
	fs.mkdirSync(path.dirname(known), { recursive: true });
	fs.writeFileSync(known, JSON.stringify(doc));
}

function pluginWithHooks(
	cfg: string,
	{
		name = "demo",
		marketplace = "market",
		marketplaceDir,
		hookEntries,
		cachedHookEntries = hookEntries,
	}: {
		name?: string;
		marketplace?: string;
		marketplaceDir?: string;
		hookEntries: [string, string][];
		cachedHookEntries?: [string, string][];
	},
) {
	const manifestOf = (entries: [string, string][]) => {
		const hooks: Record<
			string,
			Array<{ hooks: Array<{ command: string }> }>
		> = {};
		for (const [event, command] of entries) {
			if (!hooks[event]) hooks[event] = [];
			hooks[event].push({ hooks: [{ command }] });
		}
		return JSON.stringify({ hooks });
	};
	plugin(cfg, {
		name,
		marketplace,
		cached: manifestOf(cachedHookEntries),
		upstream: manifestOf(hookEntries),
	});
	if (marketplaceDir) {
		const from = path.join(cfg, "plugins", "marketplaces", marketplace);
		fs.mkdirSync(path.dirname(marketplaceDir), { recursive: true });
		fs.rmSync(marketplaceDir, { recursive: true, force: true });
		fs.renameSync(from, marketplaceDir);
	}
	return path.join(cfg, "plugins", "cache", marketplace, name, "1.0.0");
}

function pluginScript(
	installPath: string,
	rel: string,
	{ executable = true } = {},
) {
	const at = path.join(installPath, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, "#!/bin/sh\nexit 0\n");
	fs.chmodSync(at, executable ? 0o755 : 0o644);
	return at;
}

const PLUGIN_ROOT = `$${"{CLAUDE_PLUGIN_ROOT}"}`;

const pluginCmd = (rel: string) => `${PLUGIN_ROOT}/${rel}`;

describe("check-hook-liveness — the plugin cache manifest", () => {
	it("reports a cache that wires nothing where the marketplace wires a hook", () => {
		plugin(dir, {
			cached: '{"hooks": {}}',
			upstream: JSON.stringify({
				hooks: { SessionStart: [{ hooks: [{ command: "run.sh" }] }] },
			}),
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("cached 13 B against");
		expect(out).toContain("The runtime wires the cache copy");
		expect(status).toBe(1);
	});

	it("reports a cache missing the file the marketplace ships", () => {
		plugin(dir, { cached: null, upstream: '{"hooks": {"Stop": []}}' });

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("the cache holds no hooks/hooks.json at all");
		expect(status).toBe(1);
	});

	it("counts a cache copy that will not read as unverifiable, never as missing", () => {
		plugin(dir, { cached: null, upstream: '{"hooks": {"Stop": []}}' });
		fs.mkdirSync(
			path.join(dir, "plugins/cache/market/demo/1.0.0/hooks/hooks.json"),
			{ recursive: true },
		);

		const { out } = run("--only", "manifest");

		expect(out).toContain("1 plugin(s) could not be compared");
		expect(out).toContain("hooks.json will not read: EISDIR");
		expect(out).not.toContain("the cache holds no hooks/hooks.json at all");
	});

	it("counts a marketplace copy that will not read as unverifiable, never as shipping no hooks", () => {
		plugin(dir, { cached: '{"hooks": {"Stop": []}}', upstream: null });
		fs.mkdirSync(
			path.join(dir, "plugins/marketplaces/market/hooks/hooks.json"),
			{ recursive: true },
		);

		const { out } = run("--only", "manifest");

		expect(out).toContain("1 plugin(s) could not be compared");
		expect(out).toContain("hooks.json will not read: EISDIR");
	});

	it("passes where the two agree apart from formatting", () => {
		plugin(dir, {
			cached: '{"hooks":{"Stop":[]}}',
			upstream: '{\n  "hooks": {\n    "Stop": []\n  }\n}\n',
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("passes where neither side ships hooks", () => {
		plugin(dir, { cached: null, upstream: null });

		const { status } = run("--only", "manifest");

		expect(status).toBe(0);
	});

	it("ignores a plugin installed for another project", () => {
		plugin(dir, { cached: '{"hooks": {}}', upstream: '{"hooks":{"Stop":[]}}' });
		const at = path.join(dir, "plugins", "installed_plugins.json");
		const doc = JSON.parse(fs.readFileSync(at, "utf8"));
		doc.plugins["demo@market"][0].projectPath = "/somewhere/else";
		fs.writeFileSync(at, JSON.stringify(doc));

		const { status } = run("--only", "manifest");

		expect(status).toBe(0);
	});

	it("compares against the pinned commit where the marketplace is a git repo", () => {
		plugin(dir, {
			cached: '{"hooks": {}}',
			upstream: '{"hooks":{"Stop":[{"hooks":[{"command":"r.sh"}]}]}}',
			git: true,
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toMatch(/marketplace: [0-9a-f]{8}:hooks\/hooks\.json/);
		expect(status).toBe(1);
	});

	it("passes where the cache matches the blob at the pinned commit", () => {
		plugin(dir, {
			cached: '{"hooks":{"Stop":[]}}',
			upstream: '{"hooks":{"Stop":[]}}',
			git: true,
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("reads a pinned commit that ships no hooks as shipping none", () => {
		plugin(dir, { cached: null, upstream: null, git: true });

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("reports a pinned commit the clone does not hold as unreadable, never as shipping no hooks (#747)", () => {
		plugin(dir, {
			cached: '{"hooks":{"Stop":[]}}',
			upstream: '{"hooks":{"Stop":[]}}',
			git: true,
		});
		const at = path.join(dir, "plugins", "installed_plugins.json");
		const doc = JSON.parse(fs.readFileSync(at, "utf8"));
		doc.plugins["demo@market"][0].gitCommitSha = "0".repeat(40);
		fs.writeFileSync(at, JSON.stringify(doc));

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("1 plugin(s) could not be compared");
		expect(out).toContain("commit 00000000 is not in");
		expect(out).not.toContain("no hooks/hooks.json");
		expect(status).toBe(0);
	});

	it("counts a plugin sourced from another repository as unverifiable", () => {
		plugin(dir, { cached: '{"hooks":{}}', upstream: null });
		fs.writeFileSync(
			path.join(
				dir,
				"plugins/marketplaces/market/.claude-plugin/marketplace.json",
			),
			JSON.stringify({
				name: "market",
				plugins: [
					{ name: "demo", source: { source: "github", repo: "someone/else" } },
				],
			}),
		);

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("1 plugin(s) could not be compared");
		expect(out).toContain("sourced from another repository");
		expect(status).toBe(0);
	});

	it("says a divergence again when the cache goes away and comes back", () => {
		const cached = '{"hooks": {}}';
		const upstream = JSON.stringify({
			hooks: { SessionStart: [{ hooks: [{ command: "run.sh" }] }] },
		});
		plugin(dir, { cached, upstream });
		expect(run("--notify", "--only", "manifest").out).toContain("cached 13 B");

		fs.rmSync(path.join(dir, "plugins"), { recursive: true, force: true });
		run("--notify", "--only", "manifest");
		plugin(dir, { cached, upstream });

		expect(run("--notify", "--only", "manifest").out).toContain("cached 13 B");
	});

	it("stays silent when the marketplace goes unreadable and comes back diverged", () => {
		const cached = '{"hooks": {}}';
		const upstream = '{"hooks":{"Stop":[]}}';
		plugin(dir, { cached, upstream });
		expect(run("--notify", "--only", "manifest").out).toContain("demo@market");

		const marketAt = path.join(
			dir,
			"plugins/marketplaces/market/.claude-plugin/marketplace.json",
		);
		fs.chmodSync(marketAt, 0o000);
		let locked: { out: string };
		try {
			locked = run("--only", "manifest");
		} finally {
			fs.chmodSync(marketAt, 0o644);
		}

		expect(locked.out).toContain("1 plugin(s) could not be compared");

		expect(run("--notify", "--only", "manifest").out).toBe("");
	});

	it("clears the stamp though a plugin is permanently unverifiable", () => {
		const cached = '{"hooks": {}}';
		const upstream = '{"hooks":{"Stop":[]}}';
		plugin(dir, { cached, upstream });
		plugin(dir, { name: "other", marketplace: "m2", cached, upstream });
		fs.writeFileSync(
			path.join(dir, "plugins/marketplaces/m2/.claude-plugin/marketplace.json"),
			JSON.stringify({
				name: "m2",
				plugins: [
					{ name: "other", source: { source: "github", repo: "someone/else" } },
				],
			}),
		);
		expect(run("--notify", "--only", "manifest").out).toContain("demo@market");

		fs.writeFileSync(
			path.join(dir, "plugins/cache/market/demo/1.0.0/hooks/hooks.json"),
			upstream,
		);
		expect(run("--notify", "--only", "manifest").out).toBe("");
		fs.writeFileSync(
			path.join(dir, "plugins/cache/market/demo/1.0.0/hooks/hooks.json"),
			cached,
		);

		expect(run("--notify", "--only", "manifest").out).toContain("demo@market");
	});

	it("still dedupes a divergence while another plugin's marketplace is unreadable", () => {
		plugin(dir, { cached: '{"hooks": {}}', upstream: '{"hooks":{"Stop":[]}}' });
		plugin(dir, {
			name: "other",
			marketplace: "m2",
			cached: '{"hooks": {}}',
			upstream: '{"hooks":{"Stop":[]}}',
		});
		const otherMarket = path.join(
			dir,
			"plugins/marketplaces/m2/.claude-plugin/marketplace.json",
		);
		fs.chmodSync(otherMarket, 0o000);
		try {
			expect(run("--notify", "--only", "manifest").out).toContain(
				"demo@market",
			);
			expect(run("--notify", "--only", "manifest").out).toBe("");
		} finally {
			fs.chmodSync(otherMarket, 0o644);
		}
	});

	it("skips rather than passing where no plugin manifest exists", () => {
		const { out, status } = run("--only", "manifest");

		expect(out).toContain("SKIP:");
		expect(status).toBe(0);
	});

	it("says a diverged manifest once under --notify and stays silent on the next start", () => {
		plugin(dir, { cached: '{"hooks": {}}', upstream: '{"hooks":{"Stop":[]}}' });

		expect(run("--notify", "--only", "manifest").out).toContain("demo@market");
		expect(run("--notify", "--only", "manifest").out).toBe("");
	});

	it("speaks again under --notify when a second plugin's cache diverges", () => {
		plugin(dir, { cached: '{"hooks": {}}', upstream: '{"hooks":{"Stop":[]}}' });
		run("--notify", "--only", "manifest");

		plugin(dir, {
			name: "second",
			cached: '{"hooks": {}}',
			upstream: '{"hooks":{"Stop":[]}}',
		});

		expect(run("--notify", "--only", "manifest").out).toContain(
			"second@market",
		);
	});
});

describe("check-hook-liveness — a plugin-hosted hook stack (mantahostels#3515 F9)", () => {
	it("passes an enabled plugin whose manifests agree and whose script is live", () => {
		enablePlugin("demo@market");
		const installPath = pluginWithHooks(dir, {
			hookEntries: [["Stop", pluginCmd("scripts/r.sh")]],
		});
		pluginScript(installPath, "scripts/r.sh");

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("does not run the plugin-hosted checks for a plugin this repo has not enabled", () => {
		pluginWithHooks(dir, {
			hookEntries: [["Stop", pluginCmd("scripts/missing.sh")]],
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("reports a hook dropped from the plugin-hosted manifest", () => {
		enablePlugin("demo@market");
		pluginWithHooks(dir, {
			hookEntries: [
				["Stop", pluginCmd("scripts/kept.sh")],
				["SessionStart", pluginCmd("scripts/dropped.sh")],
			],
			cachedHookEntries: [["Stop", pluginCmd("scripts/kept.sh")]],
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("dropped.sh");
		expect(out).toContain("dropped in packaging");
		expect(status).toBe(1);
	});

	it("audits a plugin enabled only in the config dir's user settings (#43)", () => {
		fs.writeFileSync(
			path.join(dir, "settings.json"),
			JSON.stringify({ enabledPlugins: { "demo@market": true } }),
		);
		pluginWithHooks(dir, {
			hookEntries: [
				["Stop", pluginCmd("scripts/kept.sh")],
				["SessionStart", pluginCmd("scripts/dropped.sh")],
			],
			cachedHookEntries: [["Stop", pluginCmd("scripts/kept.sh")]],
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("dropped in packaging");
		expect(status).toBe(1);
	});

	it("lets the repo's settings switch off a user-level enablement (#43)", () => {
		fs.writeFileSync(
			path.join(dir, "settings.json"),
			JSON.stringify({ enabledPlugins: { "demo@market": true } }),
		);
		fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(repo, ".claude", "settings.json"),
			JSON.stringify({ enabledPlugins: { "demo@market": false } }),
		);
		pluginWithHooks(dir, {
			hookEntries: [["Stop", pluginCmd("scripts/missing.sh")]],
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("warns where a settings file enabling plugins does not parse, saying no plugin it enables is audited (#43)", () => {
		fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
		fs.writeFileSync(path.join(repo, ".claude", "settings.json"), "{ nope");
		pluginWithHooks(dir, {
			hookEntries: [["Stop", pluginCmd("scripts/r.sh")]],
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("does not parse, so no plugin it enables is audited");
		expect(status).toBe(0);
	});

	it("passes where the plugin-hosted manifests agree, mutation-checked", () => {
		enablePlugin("demo@market");
		pluginWithHooks(dir, {
			hookEntries: [["Stop", pluginCmd("scripts/kept.sh")]],
		});

		expect(run("--only", "manifest").out).not.toContain("dropped in packaging");

		pluginWithHooks(dir, {
			hookEntries: [
				["Stop", pluginCmd("scripts/kept.sh")],
				["SessionStart", pluginCmd("scripts/dropped.sh")],
			],
			cachedHookEntries: [["Stop", pluginCmd("scripts/kept.sh")]],
		});

		expect(run("--only", "manifest").out).toContain("dropped in packaging");
	});

	it("reports a plugin-hosted hook whose script is missing under CLAUDE_PLUGIN_ROOT", () => {
		enablePlugin("demo@market");
		pluginWithHooks(dir, {
			hookEntries: [["Stop", pluginCmd("scripts/missing.sh")]],
		});

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("missing.sh does not exist under the plugin root");
		expect(status).toBe(1);
	});

	it("reports a plugin-hosted hook whose script is not executable", () => {
		enablePlugin("demo@market");
		const installPath = pluginWithHooks(dir, {
			hookEntries: [["Stop", pluginCmd("scripts/r.sh")]],
		});
		pluginScript(installPath, "scripts/r.sh", { executable: false });

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("r.sh is not executable under the plugin root");
		expect(status).toBe(1);
	});

	it("reads a directory-source marketplace, which is never cloned under plugins/marketplaces/", () => {
		enablePlugin("demo@market");
		const marketplaceDir = path.join(path.dirname(dir), "dir-market");
		const installPath = pluginWithHooks(dir, {
			marketplaceDir,
			hookEntries: [["Stop", pluginCmd("scripts/r.sh")]],
			cachedHookEntries: [],
		});
		directoryMarketplace(dir, "market", marketplaceDir);
		pluginScript(installPath, "scripts/r.sh");
		expect(
			fs.existsSync(path.join(dir, "plugins", "marketplaces", "market")),
		).toBe(false);

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("dropped in packaging");
		expect(status).toBe(1);
	});
});

describe("check-hook-liveness — the core's self-plugin file paths (#2442)", () => {
	function selfPlugin(commands: string[]) {
		const at = path.join(repo, "self-plugin", "hooks", "hooks.json");
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(
			at,
			JSON.stringify({
				hooks: {
					Stop: [{ hooks: commands.map((command) => ({ command })) }],
				},
			}),
		);
	}
	const asCore = (...args: string[]) =>
		runWithEnv({ WFC_SCRIPT_ROOT: repo }, ...args);

	it("refuses a typo'd command path in the self-plugin file, naming the file to fix (#4701)", () => {
		script("guard-demo.sh");
		selfPlugin([
			`${MAIN_SCRIPTS.replace("scripts/", "scrpits/")}guard-demo.sh`,
		]);

		const { out, status } = asCore("--only", "self-plugin");

		expect(out).toContain("scrpits/guard-demo.sh does not exist");
		expect(out).toContain("drop its entry from self-plugin/hooks/hooks.json");
		expect(status).toBe(1);
	});

	it("reads the self-plugin file then the settings at the core, naming the file each path is in (#2572)", () => {
		script("guard-demo.sh");
		selfPlugin(['"$CLAUDE_PROJECT_DIR"/scripts/guard-demo.sh']);
		settings(['"$CLAUDE_PROJECT_DIR"/scripts/guard-gone.sh']);

		const { out, status } = asCore("--only", "self-plugin");

		expect(out).toContain("scripts/guard-gone.sh does not exist");
		expect(out).toContain("drop its entry from .claude/settings.json");
		expect(out).not.toContain("drop its entry from self-plugin");
		expect(status).toBe(1);

		script("guard-gone.sh");
		expect(asCore("--only", "self-plugin").out).toContain(
			"2 self-plugin/hooks/hooks.json and .claude/settings.json hook path(s) resolved",
		);
	});

	it("compares wfc-self as a plugin this repo enables, loaded in place from self-plugin/", () => {
		script("guard-demo.sh");
		selfPlugin(['"$CLAUDE_PROJECT_DIR"/scripts/guard-demo.sh']);
		const selfDir = path.join(repo, "self-plugin");
		fs.mkdirSync(path.join(selfDir, ".claude-plugin"), { recursive: true });
		fs.writeFileSync(
			path.join(selfDir, ".claude-plugin", "marketplace.json"),
			JSON.stringify({
				name: "wfc-self",
				plugins: [{ name: "wfc-self", source: "./" }],
			}),
		);
		directoryMarketplace(dir, "wfc-self", selfDir);
		fs.mkdirSync(path.join(dir, "plugins"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "plugins", "installed_plugins.json"),
			JSON.stringify({
				version: 2,
				plugins: { "wfc-self@wfc-self": [{ installPath: selfDir }] },
			}),
		);
		enablePlugin("wfc-self@wfc-self");

		const { out, status } = run("--only", "manifest");

		expect(out).toContain("1 plugin manifest(s) compared");
		expect(out).not.toContain("could not be compared");
		expect(status).toBe(0);
	});

	it("is BROKEN, never OK, where the core carries no self-plugin file", () => {
		const { out, status } = asCore("--only", "self-plugin");

		expect(out).toContain("BROKEN:");
		expect(out).toContain("self-plugin/hooks/hooks.json cannot be read");
		expect(status).toBe(2);
	});
});

describe("check-hook-liveness — an adopter's settings.json paths", () => {
	it("passes a wired hook whose script exists and is executable", () => {
		script("guard-demo.sh");
		settings(['"$CLAUDE_PROJECT_DIR"/scripts/guard-demo.sh']);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("refuses a command whose script does not exist, naming the script", () => {
		settings(['"$CLAUDE_PROJECT_DIR"/scripts/guard-gone.sh']);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("scripts/guard-gone.sh does not exist");
		expect(status).toBe(1);
	});

	it("catches a mistyped directory, not only a mistyped file", () => {
		script("guard-demo.sh");
		settings(['"$CLAUDE_PROJECT_DIR"/scrpits/guard-demo.sh']);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("scrpits/guard-demo.sh");
		expect(status).toBe(1);
	});

	it("refuses a directly-invoked script that is not executable, naming the script", () => {
		script("guard-demo.sh", { executable: false });
		settings(['"$CLAUDE_PROJECT_DIR"/scripts/guard-demo.sh']);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("scripts/guard-demo.sh is not executable");
		expect(status).toBe(1);
	});

	it("asks no executable bit of a script handed to node", () => {
		script("check-demo.js", { executable: false });
		settings([
			'command -v node >/dev/null 2>&1 && node "$CLAUDE_PROJECT_DIR"/scripts/check-demo.js --notify || true',
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("asks no executable bit of a script handed to python3", () => {
		script("check-demo.py", { executable: false });
		script("check-pathed.py", { executable: false });
		settings([
			'command -v python3 >/dev/null 2>&1 && python3 "$CLAUDE_PROJECT_DIR"/scripts/check-demo.py --quiet 2>&1 || true',
			'/usr/bin/python3 "$CLAUDE_PROJECT_DIR"/scripts/check-pathed.py',
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).not.toContain("not executable");
		expect(status).toBe(0);
	});

	it("reads a path relative to a cd into the project root", () => {
		script("check-demo.js", { executable: false });
		settings([
			'command -v node && cd "$CLAUDE_PROJECT_DIR" && node scripts/check-demo.js --notify',
		]);

		const { status } = run("--only", "self-plugin");

		expect(status).toBe(0);
	});

	it('does not read `cd "$CLAUDE_PROJECT_DIR"` as a hook path', () => {
		script("check-demo.js");
		settings(['cd "$CLAUDE_PROJECT_DIR" && node scripts/check-demo.js']);

		const { out } = run("--only", "self-plugin");

		expect(out).toContain("1 .claude/settings.json hook path(s) resolved");
	});

	it("resolves the brace spelling of the project-dir variable", () => {
		script("guard-brace.sh");
		settings([projectScript("guard-brace.sh")]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("1 .claude/settings.json hook path(s) resolved");
		expect(out).not.toContain("does not exist");
		expect(status).toBe(0);
	});

	it("resolves the quoted spelling too, so neither is dropped for the other", () => {
		script("guard-quoted.sh");
		settings(['"$CLAUDE_PROJECT_DIR"/scripts/guard-quoted.sh']);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("1 .claude/settings.json hook path(s) resolved");
		expect(out).not.toContain("does not exist");
		expect(status).toBe(0);
	});

	it("reads a hook entry carrying an args key, as the exec form writes it", () => {
		script("guard-exec.sh");
		settings([
			{
				type: "command",
				command: projectScript("guard-exec.sh"),
				args: [],
				timeout: 10,
			},
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("1 .claude/settings.json hook path(s) resolved");
		expect(status).toBe(0);
	});

	it("refuses an interpreter-plus-script entry whose script in args is gone, naming the missing script", () => {
		settings([
			{
				type: "command",
				command: "node",
				args: [projectScript("check-args-gone.js"), "--notify"],
			},
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain(": scripts/check-args-gone.js does not exist");
		expect(status).toBe(1);
	});

	it("resolves a script held in args without demanding it be executable", () => {
		script("check-args.js", { executable: false });
		settings([
			{
				type: "command",
				command: "node",
				args: [projectScript("check-args.js"), "--notify"],
			},
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("1 .claude/settings.json hook path(s) resolved");
		expect(out).not.toContain("not executable");
		expect(status).toBe(0);
	});

	it("steps back over the interpreter's own flags before judging direct", () => {
		script("check-flagged.js", { executable: false });
		settings([
			{
				type: "command",
				command: "node",
				args: ["--enable-source-maps", projectScript("check-flagged.js")],
			},
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).not.toContain("not executable");
		expect(status).toBe(0);
	});

	it("does not demand a wrapper's script argument be executable", () => {
		script("at-wrap.sh");
		script("check-wrapped.js", { executable: false });
		settings([
			`command -v node >/dev/null 2>&1 && ${projectScript("at-wrap.sh")} scripts/check-wrapped.js --quiet || true`,
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("2 .claude/settings.json hook path(s) resolved");
		expect(out).not.toContain("not executable");
		expect(status).toBe(0);
	});

	it("still demands the wrapper itself be executable", () => {
		script("at-wrap-bare.sh", { executable: false });
		script("check-wrapped-ok.js", { executable: false });
		settings([
			`${projectScript("at-wrap-bare.sh")} scripts/check-wrapped-ok.js`,
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("scripts/at-wrap-bare.sh is not executable");
		expect(out).not.toContain("check-wrapped-ok.js is not executable");
		expect(status).toBe(1);
	});

	it("still demands both scripts be executable when an operator chains them", () => {
		script("guard-chain-a.sh", { executable: false });
		script("guard-chain-b.sh", { executable: false });
		settings([
			`${projectScript("guard-chain-a.sh")} && ${projectScript("guard-chain-b.sh")}`,
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("scripts/guard-chain-a.sh is not executable");
		expect(out).toContain("scripts/guard-chain-b.sh is not executable");
		expect(status).toBe(1);
	});

	it("reads a scalar args rather than dropping the path it holds", () => {
		settings([
			{
				type: "command",
				command: "node",
				args: projectScript("check-scalar-gone.js"),
			},
		]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain(": scripts/check-scalar-gone.js does not exist");
		expect(status).toBe(1);
	});

	it("still refuses a brace-spelled command whose script is gone", () => {
		settings([projectScript("guard-brace-gone.sh")]);

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain(": scripts/guard-brace-gone.sh does not exist");
		expect(status).toBe(1);
	});

	it("passes a repo that has no settings.json at all", () => {
		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("is BROKEN, never OK, on a settings.json it cannot parse", () => {
		const at = path.join(repo, ".claude", "settings.json");
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(at, "{ not json");

		const { out, status } = run("--only", "self-plugin");

		expect(out).toContain("BROKEN:");
		expect(status).toBe(2);
	});
});

describe("check-hook-liveness — the five together", () => {
	it("runs the other assertions when one of them cannot answer", () => {
		settings(['"$CLAUDE_PROJECT_DIR"/scripts/guard-gone.sh']);
		plugin(dir, { cached: null, upstream: null });

		const { out, status } = run();

		expect(out).toContain("scripts/guard-gone.sh does not exist");
		expect(out).toContain("assertion not run: census");
		expect(status).toBe(1);
	});

	it("leaves the settings assertion out of the --notify surface", () => {
		settings(['"$CLAUDE_PROJECT_DIR"/scripts/guard-gone.sh']);
		plugin(dir, { cached: null, upstream: null });
		transcript(dir, "s1", []);

		const { out } = run("--notify");

		expect(out).not.toContain("guard-gone.sh");
	});

	it("refuses an --only nobody declared, listing the five it takes", () => {
		const { out, status } = run("--only", "everything");

		expect(out).toContain(
			"--only takes census, manifest, self-plugin, reap or detached",
		);
		expect(status).toBe(2);
	});
});
