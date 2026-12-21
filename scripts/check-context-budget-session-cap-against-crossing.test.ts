// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import {
	baseline,
	fragment,
	gate,
	group,
	guard,
	RULE_CAP,
	readSessionFindings,
	SESSION_CAP,
	settings,
	stageFragment,
	useMainRepo,
	write,
} from "./lib/context-budget-session-cap-testkit.ts";

describe("--against HEAD over a guard's own bytes", () => {
	useMainRepo();

	it("refuses a commit whose group first crosses SESSION_CAP, naming the group, its size at HEAD and the bytes added", () => {
		const n = Math.ceil((SESSION_CAP - 200) / (RULE_CAP - 750 - 1));
		const each = Math.floor((SESSION_CAP - 200) / n);
		const staged = each + 750;
		expect(staged, "the staged fragment must stay under RULE_CAP").toBeLessThan(
			RULE_CAP,
		);
		expect(n * each, "HEAD's group must start UNDER the cap").toBeLessThan(
			SESSION_CAP,
		);
		expect(n * each + 750, "the commit must cross it").toBeGreaterThan(
			SESSION_CAP,
		);
		settings({ Bash: group("Bash", n, each) });
		baseline();
		stageFragment("rule-bash-0", staged);
		const r = gate("--json");
		expect(r.status).toBe(1);
		expect(JSON.stringify(r.json().added)).toContain("PreToolUse Bash");
		expect(gate().stderr).toContain(
			`HEAD had ${n * each} B, so this commit adds ${staged - each} B.`,
		);
	});

	function gatedCrossing(modules: string[]) {
		vi.stubEnv("WFC_MODULES", undefined);
		const gated = 3000;
		const plainTotal = SESSION_CAP - 13 - gated;
		const n = Math.ceil(plainTotal / (RULE_CAP - 26 - 1));
		const each = Math.floor(plainTotal / n);
		const base = n * each + gated;
		expect(
			each + 26,
			"the staged fragment must stay under RULE_CAP",
		).toBeLessThan(RULE_CAP);
		expect(base, "HEAD's group must start UNDER the cap").toBeLessThan(
			SESSION_CAP,
		);
		expect(base + 26, "the commit must cross it").toBeGreaterThan(SESSION_CAP);
		const plain = group("Bash", n, each);
		fragment("rule-gated", gated);
		write(
			"scripts/guard-gated.js",
			'module.exports = (ctx) => ({\n\tinjectRules: ["rule-gated"],\n\tskip: [\n\t\t...ruleModule(ctx, "site", ["rule-gated"]),\n\t],\n});\n',
		);
		write(
			".claude/workflow-core.json",
			JSON.stringify({ contract: 1, modules }),
		);
		settings({ Bash: [...plain, "guard-gated.js"] });
		baseline();
		stageFragment("rule-bash-0", each + 26);
		return base;
	}

	it("refuses a crossing whose bytes include a module-gated id, naming the group, its size at HEAD and the bytes added", () => {
		const base = gatedCrossing(["site"]);
		expect(
			readSessionFindings().map((f: { total: number }) => f.total),
			"the level run must see the crossing",
		).toEqual([base + 26]);
		const r = gate("--json");
		expect(r.status).toBe(1);
		expect(JSON.stringify(r.json().added)).toContain("PreToolUse Bash");
		expect(gate().stderr).toContain(
			`HEAD had ${base} B, so this commit adds 26 B.`,
		);
	});

	it("passes the same commit where the config has the module off", () => {
		gatedCrossing([]);
		expect(readSessionFindings()).toEqual([]);
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("refuses a commit whose fragment first crosses RULE_CAP, naming the fragment, its size at HEAD and the bytes added", () => {
		fragment("rule-whale", RULE_CAP - 100);
		guard("guard-whale.js", ["rule-whale"]);
		fragment("rule-dummy", 200);
		guard("guard-dummy.js", ["rule-dummy"]);
		settings({ Bash: ["guard-whale.js", "guard-dummy.js"] });
		baseline();
		stageFragment("rule-whale", RULE_CAP + 100);
		const r = gate("--json");
		expect(r.status).toBe(1);
		expect(JSON.stringify(r.json().added)).toContain("rule-whale");
		expect(gate().stderr).toContain(
			`HEAD had ${RULE_CAP - 100} B, so this commit adds 200 B.`,
		);
	});

	it("passes a fragment this commit leaves under RULE_CAP", () => {
		fragment("rule-whale", RULE_CAP - 100);
		guard("guard-whale.js", ["rule-whale"]);
		settings({ Bash: ["guard-whale.js"] });
		baseline();
		stageFragment("rule-whale", RULE_CAP - 50);
		const r = gate("--json");
		expect(r.status).toBe(0);
		expect(r.json().added).toEqual([]);
	});
});
