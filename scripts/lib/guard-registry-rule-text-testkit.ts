import { beforeEach, vi } from "vitest";
import { perCaseRoots } from "./guard-registry-testkit.ts";

export function ruleTextSandbox() {
	const roots = perCaseRoots("guard-registry-rule-text-");
	beforeEach(() => {
		vi.stubEnv("CLAUDE_CONFIG_DIR", roots.mint("config-"));
	});
	return roots;
}

export function triggerRule(id: string, guard: string): string {
	return `- **Commit by pathspec.** The rule itself is in \`rule:${id}\`. **Enforced** (#117): \`${guard}\` prints it.`;
}

export function preemptiveEmitter(...ids: string[]): string {
	return `#!/usr/bin/env node\nmodule.exports = () => ({ injectRules: [${ids.map((id) => `"${id}"`).join(", ")}] });\n`;
}
