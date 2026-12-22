// @vitest-environment node

import { expect, it } from "vitest";
import { buildNeedsGen } from "./lib/precommit-test-stamp-testkit.ts";

it("refuses a pre-lock suite red on an undeclared gitignored file, naming worktreeLinks as the way round (#1767; pair: links each gitignored path worktreeLinks declares)", () => {
	const f = buildNeedsGen({ commands: { test: "sh stub.sh" } });
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("stub: gen.txt is missing");
	expect(r.out).toContain(
		"name it in `worktreeLinks` in .claude/workflow-core.json",
	);
});
