// @vitest-environment node
// full-sweep-only: #5528

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { setPendingConsent } from "./lib/adopter-consent.js";
import {
	claudeStub,
	type Fixture,
	fixture,
	MARKET,
	procFixture,
	readConsentOf,
	readRotations,
	sessionEnd,
	setUpReconcileCleanup,
} from "./lib/reconcile-plugin-testkit.ts";

setUpReconcileCleanup();

describe("reconcile-plugin.js leaves the supply alone once the install is at the pin (#747)", () => {
	it("still materialises an install off the pin, and leaves the consent standing while the walk defers on a dirty tree", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		fs.writeFileSync(path.join(at.root, "scratch.txt"), "not committed");
		const got = sessionEnd(at);
		expect(
			readRotations(at).filter((c) => c.includes("marketplace add")),
		).toHaveLength(1);
		expect(got.text).toContain("materialised v2.0.0");
		expect(got.text).toMatch(/not clean/);
		expect(readConsentOf(at, "v2.0.0")).not.toBeNull();
	});

	it("never calls materialise, and still runs the walk and clears the consent", () => {
		const at = fixture({
			pinRef: "v1.0.0",
			installedVersion: "1.0.0",
			supplyRef: "v0.9.0",
		});
		setPendingConsent(at.root, "v1.0.0", { configDir: at.configDir });
		installWalker(
			at.configDir,
			`exports.walkAndCommit = (at) => { at.out("stub walker ran"); return { action: "committed", lines: [] }; };\n`,
		);
		const got = sessionEnd(at);
		expect(readRotations(at)).toEqual([]);
		expect(got.text).toContain("already installed at v1.0.0");
		expect(got.text).not.toContain("v0.9.0");
		expect(got.text).toContain("stub walker ran");
		expect(readConsentOf(at, "v1.0.0")).toBeNull();
	});

	function walkOnly() {
		const at = fixture({ pinRef: "v1.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v1.0.0", { configDir: at.configDir });
		installWalker(
			at.configDir,
			`exports.walkAndCommit = (at) => { at.out("stub walker ran"); return { action: "committed", lines: [] }; };\n`,
		);
		return at;
	}

	it("walks past sessions under its own config dir that work elsewhere, and a linked worktree's (#5286)", () => {
		const at = walkOnly();
		const worktree = path.join(at.root, ".claude", "worktrees", "w");
		fs.mkdirSync(worktree, { recursive: true });
		fs.writeFileSync(path.join(worktree, ".git"), "gitdir: x\n");
		const procs = procFixture(at, [
			{ pid: "500", args: "claude", configDir: at.configDir, cwd: at.tmp },
			{ pid: "501", args: "claude", configDir: at.configDir, cwd: worktree },
		]);
		const got = sessionEnd(at, procs);
		expect(got.text).not.toContain("deferring");
		expect(got.text).toContain("stub walker ran");
		expect(readConsentOf(at, "v1.0.0")).toBeNull();
	});

	it("clears the consent where an in-session walk already landed, and walks nothing again (#5286)", () => {
		const at = fixture({ pinRef: "v1.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v1.0.0", { configDir: at.configDir });
		installWalker(
			at.configDir,
			`exports.walkAndCommit = () => ({ action: "up-to-date", lines: [] });\n`,
		);
		const got = sessionEnd(at);
		expect(got.text).toContain("the next session in");
		expect(readConsentOf(at, "v1.0.0")).toBeNull();
	});

	it("defers on a session in this checkout under any config dir, or one whose cwd cannot be read (#5286)", () => {
		const at = walkOnly();
		const sub = path.join(at.root, ".claude");
		const procs = procFixture(at, [
			{
				pid: "600",
				args: "claude",
				configDir: path.join(at.tmp, "o"),
				cwd: sub,
			},
			{ pid: "601", args: "claude", configDir: path.join(at.tmp, "o") },
		]);
		const got = sessionEnd(at, procs);
		expect(got.text).toContain("deferring the v1.0.0 migration walk");
		expect(got.text).toContain("(pid 600, 601)");
		expect(got.text).not.toContain("stub walker ran");
		expect(readConsentOf(at, "v1.0.0")).not.toBeNull();
	});
});

function installWalker(configDir: string, body: string) {
	const installPath = path.join(configDir, "plugins/cache", MARKET, "1.0.0");
	const at = path.join(installPath, "scripts", "lib", "walk-and-commit.js");
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
	return installPath;
}

describe("reconcile-plugin.js's walker is the fresh install's own (#682)", () => {
	const endWithConsent = (at: Fixture, extra: Record<string, string> = {}) => {
		setPendingConsent(at.root, "v1.0.0", { configDir: at.configDir });
		return sessionEnd(at, extra);
	};

	it("loads the walker from installPath and hands it plain values and its out callback only", () => {
		const at = fixture({ pinRef: "v1.0.0", installedVersion: "1.0.0" });
		const log = path.join(at.tmp, "walker-args.json");
		const installPath = installWalker(
			at.configDir,
			`exports.walkAndCommit = (at) => {
	const seen = {};
	for (const [k, v] of Object.entries(at)) seen[k] = typeof v === "function" ? "function" : v;
	require("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(seen));
	at.out("stub walker ran");
	return { action: "committed", lines: [] };
};\n`,
		);
		const stub = claudeStub(at);
		const got = endWithConsent(at, { WFC_CLAUDE_BIN: stub });
		expect(got.text).toContain("install's own walker");
		expect(got.text).toContain("stub walker ran");
		const seen = JSON.parse(fs.readFileSync(log, "utf8"));
		expect(Object.keys(seen).sort()).toEqual([
			"claudeBin",
			"configDir",
			"out",
			"pluginRoot",
			"root",
		]);
		expect(seen).toEqual({
			root: at.root,
			pluginRoot: installPath,
			configDir: at.configDir,
			out: "function",
			claudeBin: stub,
		});
		expect(readConsentOf(at, "v1.0.0")).toBeNull();
	});

	it("falls back to the bundled walker, saying so, where the install carries none", () => {
		const at = fixture({ pinRef: "v1.0.0", installedVersion: "1.0.0" });
		const { text } = endWithConsent(at);
		expect(text).toMatch(
			/bundled walker, \S+scripts\/lib\/walk-and-commit\.js/,
		);
		expect(text).toContain("could not be used (no ");
		expect(text).toContain("migration walk: committed");
	});

	it("falls back to the bundled walker, saying so, where loading the install's throws", () => {
		const at = fixture({ pinRef: "v1.0.0", installedVersion: "1.0.0" });
		installWalker(at.configDir, 'throw new Error("broken release");\n');
		const { text } = endWithConsent(at);
		expect(text).toContain("bundled walker");
		expect(text).toContain("threw: broken release");
		expect(text).toContain("migration walk: committed");
	});

	it("keeps the fallback to one line where the load error spans several", () => {
		const at = fixture({ pinRef: "v1.0.0", installedVersion: "1.0.0" });
		installWalker(at.configDir, 'require("./missing-lib.js");\n');
		const line = endWithConsent(at)
			.text.split("\n")
			.find((l) => l.includes("bundled walker"));
		expect(line).toContain("threw: Cannot find module './missing-lib.js'");
	});
});
