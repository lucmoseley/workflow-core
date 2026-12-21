// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baseline,
	dir,
	fragment,
	gate,
	git,
	group,
	OVER_EACH,
	OVER_N,
	OVER_TOTAL,
	STAGED_FRAGMENT,
	selfPlugin,
	settings,
	stageFragment,
	useMainRepo,
	write,
} from "./lib/context-budget-session-cap-testkit.ts";

describe("--against HEAD over a guard's own bytes", () => {
	useMainRepo();

	it("refuses a growth a core tree wires from its self-plugin file (#2445)", () => {
		settings({});
		selfPlugin({ Bash: group("Bash", OVER_N, OVER_EACH) });
		baseline();
		stageFragment("rule-bash-0", STAGED_FRAGMENT);
		const r = gate("--json");
		expect(r.status).not.toBe(0);
		expect(JSON.stringify(r.json().added)).toContain("PreToolUse Bash");
	});

	function headTotal() {
		const said = /HEAD had (\d+) B/.exec(gate().stderr)?.[1];
		if (said === undefined) throw new Error("the refusal named no HEAD size");
		return Number(said);
	}

	it("measures HEAD's {command:} lines from HEAD's config, never the live one (#6237)", () => {
		const head = "npm run test:x";
		const placeholder = "{command:test}";
		const config = (test: string) =>
			write(
				".claude/workflow-core.json",
				JSON.stringify({ contract: 1, commands: { test } }),
			);
		config(head);
		settings({ Bash: group("Bash", OVER_N, OVER_EACH) });
		write(
			"docs/agents/rules/rule-bash-1.txt",
			placeholder + "x".repeat(OVER_EACH - placeholder.length),
		);
		baseline();
		stageFragment("rule-bash-0", STAGED_FRAGMENT);
		config("t");
		expect(headTotal()).toBe(OVER_TOTAL - placeholder.length + head.length);
	});

	it("measures HEAD's core-path rewrites from HEAD's file set, never the live one (#6237)", () => {
		const named = "scripts/tool-6237.js";
		settings({});
		selfPlugin({ Bash: group("Bash", OVER_N, OVER_EACH) });
		write(
			"docs/agents/rules/rule-bash-1.txt",
			`${named} ${"x".repeat(OVER_EACH - named.length - 1)}`,
		);
		write(named, "");
		baseline();
		stageFragment("rule-bash-0", STAGED_FRAGMENT);
		fs.rmSync(path.join(dir, named));
		expect(
			headTotal(),
			"HEAD carries the file, so its install path replaces the name",
		).toBeGreaterThan(OVER_TOTAL);
		git("rm", "-q", "--cached", "--", named);
		git("commit", "-q", "--no-verify", "-m", "drop", "--", named);
		write(named, "");
		expect(headTotal(), "a live-only copy is not HEAD's").toBe(OVER_TOTAL);
	});

	it("reads each side's dispatcher cores from that side's own manifest (#2924)", () => {
		const manifest = (cores: string[]) =>
			write(
				"scripts/lib/guard-cores.json",
				JSON.stringify({
					PreToolUse: cores.map((core) => ({
						name: core,
						core,
						tools: "Bash",
						failure: "open",
					})),
				}),
			);
		settings({ Bash: ["guard-dispatch.js"] });
		write("scripts/guard-dispatch.js", "");
		fragment("rule-bash-0", 500);
		write("scripts/lib/core-a.js", 'ctx.ruleText("rule-bash-0");\n');
		manifest(["core-a.js"]);
		baseline();
		manifest(["core-a.js", "core-unwritten.js"]);
		stageFragment("rule-bash-0", 600);
		const r = gate("--json");
		expect(r.stderr).not.toContain("BROKEN");
		expect(r.status).toBe(0);
	});
});
