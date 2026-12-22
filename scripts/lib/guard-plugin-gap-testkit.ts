import path from "node:path";
import { expect } from "vitest";
import { adopterFixtures } from "./plugin-state-testkit.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.join(__dirname, "../guard-plugin-gap.js");

export const PAYLOAD = JSON.stringify({
	hook_event_name: "SessionStart",
	source: "startup",
});

export const fixture = adopterFixtures("wfc-guard-plugin-gap-");

export function report({
	root,
	pluginRoot,
	configDir,
	env = {},
}: {
	root: string;
	pluginRoot?: string;
	configDir: string;
	env?: Record<string, string>;
}): string | null {
	const r = runInProcess(SCRIPT, [], {
		stdin: PAYLOAD,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_PLUGIN_ROOT: pluginRoot,
			CLAUDE_CONFIG_DIR: configDir,
			WORKFLOW_CORE_DIR: undefined,
			WORKFLOW_CORE_CHECKOUT: undefined,
			WFC_CLAUDE_CONFIG_A: configDir,
			WFC_CLAUDE_CONFIG_B: configDir,
			WFC_CLAUDE_CONFIG_C: configDir,
			...env,
		},
	});
	expect(r.status).toBe(0);
	if (r.stdout === "") return null;
	return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}
