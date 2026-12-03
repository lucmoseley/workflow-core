// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { buildToolCall, runCore, splitCheckout } from "./guard-core-testkit.ts";

let at: { main: string; worktree: string };

freshSandbox((sb) => {
	at = splitCheckout(path.join(sb.dir, "split"));
});

const newChecker = (root: string) => {
	fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
	fs.writeFileSync(path.join(root, "scripts", "check-new.js"), "// new\n");
};

const verdict = () =>
	runCore(
		"guard-registry-atomicity",
		buildToolCall("Bash", {
			command: 'node scripts/commit-paths.js -m "x" -- scripts/check-new.js',
		}),
		{ root: at.main, worktree: at.worktree },
	).output;

describe("a commit from a worktree is judged on the worktree's files (#4242)", () => {
	it("refuses the unwired checker the worktree holds", () => {
		newChecker(at.worktree);
		const out = verdict();
		expect(out?.permissionDecision).toBe("deny");
		expect(out?.permissionDecisionReason).toContain("scripts/check-new.js");
	});

	it("refuses nothing where only the main checkout holds it", () => {
		newChecker(at.main);
		expect(verdict()?.permissionDecision).toBeUndefined();
	});
});
