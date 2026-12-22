// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { renderHookShim } from "./lib/adopter-skeleton.js";
import { fixture, report } from "./lib/guard-plugin-gap-testkit.ts";
import { SPENT_MS } from "./lib/hook-deadline.js";
import { writeJson } from "./lib/plugin-state-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const closed = {
	pinRef: "v1.1.8",
	installedVersion: "1.1.8",
	supplyTag: "v1.1.8",
};

describe("guard-plugin-gap.js checks each pre-#1839 hook's WFC_PLUGIN_ROOT (#1168)", () => {
	const installHooks = (root: string, at: string, hooks: string[]) => {
		fs.mkdirSync(path.join(root, ".husky"), { recursive: true });
		for (const hook of hooks)
			fs.writeFileSync(
				path.join(root, ".husky", hook),
				`#!/usr/bin/env sh\n# header\nWFC_PLUGIN_ROOT="${at}"\nexport WFC_PLUGIN_ROOT\n`,
			);
	};

	it("FAILs a hook root that no longer exists, naming the hooks and the repoint command", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const gone = path.join(path.dirname(pluginRoot), "cache", "1.1.12");
		installHooks(root, gone, ["pre-commit", "pre-push"]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			`FAIL: .husky/pre-commit, .husky/pre-push run from ${gone}, which no longer exists`,
		);
		expect(text).toContain("this repo cannot commit");
		expect(text).toContain(
			`node ${pluginRoot}/scripts/upgrade.js --root ${root} --plugin-root ${pluginRoot}`,
		);
		expect(text).not.toContain("WARN:");
	});

	it("WARNs a hook root that exists but is not the running one, naming both versions", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const older = path.join(path.dirname(pluginRoot), "cache", "1.1.5");
		writeJson(path.join(older, ".claude-plugin", "plugin.json"), {
			version: "1.1.5",
		});
		installHooks(root, older, ["pre-commit"]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			`WARN: .husky/pre-commit run workflow-core 1.1.5 (${older}), this session runs 1.1.8 (${pluginRoot})`,
		);
		expect(text).toContain(`${pluginRoot}/scripts/upgrade.js`);
		expect(text).not.toContain("FAIL:");
	});

	it("prints nothing where every hook names the running root", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installHooks(root, pluginRoot, ["pre-commit", "pre-push"]);

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("is silent where the hook and the session reach one install through two config dirs symlinking one plugins directory (#1788)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const shared = path.dirname(pluginRoot);
		const seats = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-plugin-seats-"));
		onTestFinished(() => fs.rmSync(seats, { recursive: true, force: true }));
		const seat = (name: string) => {
			const dir = path.join(seats, name);
			fs.mkdirSync(dir);
			fs.symlinkSync(shared, path.join(dir, "plugins"));
			return path.join(dir, "plugins", path.basename(pluginRoot));
		};
		const running = seat("seat-a");
		installHooks(root, seat("seat-b"), ["pre-commit"]);

		expect(report({ root, pluginRoot: running, configDir })).toBeNull();
	});

	it("with no running root, FAILs a missing root, naming the hook and offering upgrade.js, and stays silent on an existing one", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const gone = path.join(path.dirname(pluginRoot), "cache", "1.1.12");
		installHooks(root, gone, ["pre-commit"]);
		installHooks(root, pluginRoot, ["pre-push"]);

		const text = report({ root, configDir });
		expect(text).toContain(`FAIL: .husky/pre-commit run from ${gone}`);
		expect(text).not.toContain("pre-push");
		expect(text).toContain("node <installed plugin root>/scripts/upgrade.js");
	});

	it("reads a root line with trailing whitespace as its path, not a missing one", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		fs.mkdirSync(path.join(root, ".husky"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".husky", "pre-commit"),
			`#!/usr/bin/env sh\nWFC_PLUGIN_ROOT="${pluginRoot}" \n`,
		);

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("is silent over workflow-core's own hooks, which carry no WFC_PLUGIN_ROOT line", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		fs.cpSync(path.join(__dirname, "..", ".husky"), path.join(root, ".husky"), {
			recursive: true,
		});

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});
});

describe("guard-plugin-gap.js checks that the hook shims resolve a core (#1839)", () => {
	const installShims = (root: string, hooks: string[]) => {
		fs.mkdirSync(path.join(root, ".husky"), { recursive: true });
		for (const hook of hooks)
			fs.writeFileSync(path.join(root, ".husky", hook), renderHookShim(hook));
	};

	it("is silent where the install record resolves, whatever this session runs", () => {
		const { root, configDir } = fixture(closed);
		installShims(root, ["pre-commit", "pre-push"]);

		expect(report({ root, pluginRoot: "/elsewhere", configDir })).toBeNull();
	});

	it("is silent in a linked worktree, which resolves through the main checkout's install record", () => {
		const { root, configDir } = fixture(closed);
		const git = (...args: string[]) =>
			execFileSync(
				"git",
				["-c", "user.name=t", "-c", "user.email=t@t", ...args],
				{ cwd: root, stdio: "pipe" },
			);
		git("init", "-q", "-b", "main");
		git("add", "-A");
		git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "seed");
		const linked = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "wfc-gap-linked-")),
		);
		onTestFinished(() => fs.rmSync(linked, { recursive: true, force: true }));
		git("worktree", "add", "-q", "--detach", path.join(linked, "wt"));
		installShims(path.join(linked, "wt"), ["pre-commit"]);

		expect(
			report({
				root: path.join(linked, "wt"),
				pluginRoot: "/elsewhere",
				configDir,
			}),
		).toBeNull();
	});

	const hungLookupEnv = () => {
		const bin = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-gap-bin-"));
		onTestFinished(() => fs.rmSync(bin, { recursive: true, force: true }));
		const realGit = execFileSync("sh", ["-c", "command -v git"], {
			encoding: "utf8",
		}).trim();
		fs.writeFileSync(
			path.join(bin, "git"),
			[
				"#!/bin/sh",
				'[ "$*" = "rev-parse --path-format=absolute --git-common-dir --show-toplevel" ] && exec sleep 30',
				`exec ${shellQuote(realGit)} "$@"`,
				"",
			].join("\n"),
			{ mode: 0o755 },
		);
		return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
	};

	const withHookClockSpent = (spentS: number) => {
		const real = process.uptime.bind(process);
		let first = true;
		vi.spyOn(process, "uptime").mockImplementation(() => {
			const extra = first ? 0 : spentS;
			first = false;
			return real() + extra;
		});
		onTestFinished(() => {
			vi.restoreAllMocks();
		});
	};

	it("WARNs where git hangs, not the FAIL a lookup that finds no core prints (#7394)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit"]);

		const text = report({ root, pluginRoot, configDir, env: hungLookupEnv() });
		expect(text).toContain(
			"WARN: .husky/pre-commit could not be checked: their workflow-core lookup did not finish within 3000 ms.",
		);
		expect(text).not.toContain("FAIL:");
	});

	it("gives a hung lookup only what the hook's SessionStart budget leaves (#7557)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit"]);
		withHookClockSpent(5);

		const text = report({ root, pluginRoot, configDir, env: hungLookupEnv() });
		const allowed = Number(text?.match(/did not finish within (\d+) ms/)?.[1]);
		expect(allowed).toBeGreaterThan(SPENT_MS);
		expect(allowed).toBeLessThanOrEqual(2000);
	});

	it("WARNs without spawning the lookup where the budget is already spent (#7557)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit"]);
		withHookClockSpent(8);

		expect(
			report({ root, pluginRoot, configDir, env: hungLookupEnv() }),
		).toContain(
			"WARN: .husky/pre-commit could not be checked: this hook's 7000 ms budget was spent before their workflow-core lookup could run.",
		);
	});

	it("FAILs every shim where no core resolves, with resolve-core's reason and both fixes", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit", "pre-push"]);
		writeJson(path.join(configDir, "plugins", "installed_plugins.json"), {
			plugins: {},
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			"FAIL: .husky/pre-commit, .husky/pre-push find no workflow-core to run",
		);
		expect(text).toContain(
			`no workflow-core directory for pin v1.1.8 — WORKFLOW_CORE_DIR and WORKFLOW_CORE_CHECKOUT are unset, and ${path.join(configDir, "plugins", "installed_plugins.json")} records no workflow-core@wc install for ${root}`,
		);
		expect(text).toContain("set WORKFLOW_CORE_DIR");
		expect(text).not.toContain("upgrade.js --root");
	});
});
