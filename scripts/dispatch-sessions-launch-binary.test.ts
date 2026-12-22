// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const fx = dispatchFixture();
const {
	stubClaude,
	stubPath,
	buildBaseEnv,
	launchArgv,

	readArgvLines,

	runCore,
} = fx;

describe("the WFC_CLAUDE_BIN fallback (mantahostels#1401)", () => {
	function shadowDir(): string {
		const shadow = path.join(fx.dir, "shadow");
		fs.mkdirSync(shadow);
		stubClaude({ at: path.join(shadow, "claude"), agentsJson: "[]" });
		return shadow;
	}

	it("resolves the bare `claude` default through PATH, never the founder's real CLI", async () => {
		const env = buildBaseEnv({ PATH: `${shadowDir()}:${process.env.PATH}` });
		delete env.WFC_CLAUDE_BIN;

		const r = await fx.runCoreUnder(["--dry-run", "sonnet", "/implement 341"], {
			cwd: process.cwd(),
			env,
		});

		expect(r.code).toBe(0);
		expect(r.stdout).toContain(
			"would launch: env -u WFC_REPO_ROOT -u CLAUDE_PROJECT_DIR -u WFC_DISPATCH_ROOT claude ",
		);
		expect(readArgvLines().some((l) => l.includes("-p /usage"))).toBe(true);
		expect(readArgvLines().some((l) => l.includes("agents --json"))).toBe(true);
	});
});

describe("a launch killed from outside (#5145)", () => {
	it("reports the kill, records nothing for it, and goes on to the next member", async () => {
		stubClaude({});
		const killed = path.join(fx.dir, "killed-claude");
		fs.writeFileSync(
			killed,
			`#!/bin/bash\n[[ " $* " == *" --bg "* ]] && [[ "$*" == *"/implement 341"* ]] && kill -9 $$\nexec ${shellQuote(stubPath())} "$@"\n`,
			{ mode: 0o755 },
		);
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{ WFC_CLAUDE_BIN: killed },
		);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain(
			"REFUSED: /implement 341 — not launching this member.\n  (claude exited 137; not recorded as launched.)",
		);
		expect(r.stderr).not.toContain("did not return within");
		expect(launchArgv()).toContain("/wayfinder 1114");
	});
});

describe("a launch the launcher refuses (#5918)", () => {
	it("carries the launcher's own line under the member's REFUSED header", async () => {
		stubClaude({});
		const refusing = path.join(fx.dir, "refusing-claude");
		fs.writeFileSync(
			refusing,
			`#!/bin/bash\n[[ " $* " == *" --bg "* ]] && { echo "Workspace not trusted."; exit 1; }\nexec ${shellQuote(stubPath())} "$@"\n`,
			{ mode: 0o755 },
		);
		const r = await runCore(["opus", "/implement 341"], {
			WFC_CLAUDE_BIN: refusing,
		});
		expect(r.stderr).toContain(
			"REFUSED: /implement 341 — not launching this member.\n  Workspace not trusted.\n  (claude exited 1; not recorded as launched.)",
		);
	});
});

describe("the WFC_CLAUDE_BIN seam (mantahostels#1374)", () => {
	it("launches through the binary WFC_CLAUDE_BIN names", async () => {
		stubClaude({});
		expect((await runCore(["sonnet", "/implement 341"])).code).toBe(0);
		expect(launchArgv()).toContain("--bg");
	});

	it("ignores a `claude` found on PATH when WFC_CLAUDE_BIN names another", async () => {
		stubClaude({});
		const shadowDir = path.join(fx.dir, "shadow");
		fs.mkdirSync(shadowDir);
		const shadowArgv = path.join(shadowDir, "argv");
		fs.writeFileSync(
			path.join(shadowDir, "claude"),
			`#!/bin/bash\nprintf '%s\\n' "$*" >> ${shellQuote(shadowArgv)}\nprintf 'launched\\n'\n`,
			{ mode: 0o755 },
		);
		const r = await fx.runCore(
			["sonnet", "/implement 341"],
			// claude-route-exempt: #3559
			{ PATH: `${shadowDir}:${process.env.PATH}` },
		);
		expect(r.code).toBe(0);
		expect(fs.existsSync(shadowArgv)).toBe(false);
		expect(launchArgv()).toContain("--bg");
	});

	it("passes the seam down to the duplicate check it shells out to", async () => {
		stubClaude({ agentsJson: "" });
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(readArgvLines().some((l) => l.includes("agents --json"))).toBe(true);
		expect(r.stderr).toContain(`${stubPath()} agents --json`);
	});
});
