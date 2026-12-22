// @vitest-environment node
// full-sweep-only: #5528

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decline, setPendingConsent } from "./lib/adopter-consent.js";
import { writeJson } from "./lib/plugin-state-testkit.ts";
import {
	type Fixture,
	fixture,
	readClaudeCalls,
	readConsentOf,
	readReportOutcome,
	SCRIPT,
	sessionEnv,
} from "./lib/reconcile-plugin-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("reconcile-plugin.js's command line", () => {
	function handRun(at: Fixture) {
		const env = sessionEnv(at);
		delete env.CLAUDE_PLUGIN_ROOT;
		const r = runInProcess(SCRIPT, ["--session-end"], { env });
		expect(r.status).toBe(0);
		return r;
	}

	it.each([
		["no-plugin", "set CLAUDE_PLUGIN_ROOT", null],
		[
			"no-pin",
			"pins no git-sourced plugin",
			(at: Fixture) =>
				writeJson(path.join(at.root, ".claude", "settings.json"), {}),
		],
		[
			"declined",
			"declined the pinned tag",
			(at: Fixture) => decline(at.root, "v2.0.0", { configDir: at.configDir }),
		],
		["no-consent", "no consent is pending", null],
	])(
		"says on stderr why a hand run stopped at %s (#4741)",
		(stop, why, arrange) => {
			const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
			if (stop !== "no-plugin")
				fs.cpSync(
					path.join(at.pluginRoot, ".claude-plugin"),
					path.join(at.root, ".claude-plugin"),
					{ recursive: true },
				);
			if (stop !== "no-consent")
				setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
			arrange?.(at);
			const r = handRun(at);
			expect(r.stderr).toContain("reconcile-plugin: stopped — ");
			expect(r.stderr).toContain(why);
			expect(r.stdout).toBe("");
			expect(readClaudeCalls(at)).toEqual([]);
			expect(readReportOutcome(at)).toBeNull();
		},
	);

	it("does nothing at all without the flag", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const r = runInProcess(SCRIPT, [], { env: sessionEnv(at) });
		expect(r.stdout).toBe("");
		expect(r.status).toBe(0);
		expect(readClaudeCalls(at)).toEqual([]);
		expect(readConsentOf(at, "v2.0.0")).not.toBeNull();
	});
});
