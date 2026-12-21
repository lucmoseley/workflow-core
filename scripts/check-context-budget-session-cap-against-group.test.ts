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
	guard,
	OVER_EACH,
	OVER_N,
	OVER_TOTAL,
	STAGED_FRAGMENT,
	settings,
	stageFragment,
	useMainRepo,
} from "./lib/context-budget-session-cap-testkit.ts";

describe("--against HEAD over a guard's own bytes", () => {
	useMainRepo();

	it("passes a rise that leaves the group inside its cap", () => {
		settings({ Bash: group("Bash", 2, 500) });
		baseline();
		stageFragment("rule-bash-0", 1200);
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("refuses a commit that grows an already-over-cap group, naming the group, its size at HEAD and the bytes added", () => {
		settings({ Bash: group("Bash", OVER_N, OVER_EACH) });
		baseline();
		stageFragment("rule-bash-0", STAGED_FRAGMENT);
		const r = gate("--json");
		expect(r.status).not.toBe(0);
		expect(JSON.stringify(r.json().added)).toContain("PreToolUse Bash");
		expect(gate().stderr).toContain(
			`HEAD had ${OVER_TOTAL} B, so this commit adds ${STAGED_FRAGMENT - OVER_EACH} B.`,
		);
	});

	it("refuses a commit that wires another guard onto an over-cap group, naming the new total", () => {
		const wired = group("Bash", OVER_N, OVER_EACH);
		settings({ Bash: wired });
		baseline();
		fragment("rule-extra", 2000);
		guard("guard-extra.js", ["rule-extra"]);
		settings({ Bash: [...wired, "guard-extra.js"] });
		git("add", "--", ".claude/settings.json");
		git("add", "--", "scripts/guard-extra.js");
		git("add", "--", "docs/agents/rules/rule-extra.txt");
		const r = gate("--json");
		expect(r.status).not.toBe(0);
		expect(JSON.stringify(r.json().added)).toContain(`${OVER_TOTAL + 2000} B`);
	});

	it("passes an over-cap group the commit leaves alone", () => {
		settings({ Bash: group("Bash", OVER_N, OVER_EACH) });
		baseline();
		fs.writeFileSync(path.join(dir, "CLAUDE.md"), "xx\n");
		git("add", "--", "CLAUDE.md");
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("passes a commit that sheds from an over-cap group", () => {
		settings({ Bash: group("Bash", OVER_N, OVER_EACH) });
		baseline();
		stageFragment("rule-bash-0", 500);
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.status).toBe(0);
	});
});
