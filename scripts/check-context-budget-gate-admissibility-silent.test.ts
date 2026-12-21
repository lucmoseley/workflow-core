// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baseline,
	CAP,
	dir,
	gate,
	git,
	pool,
	run,
	skill,
	stage,
	useMainRepo,
} from "./lib/context-budget-tree-testkit.ts";

describe("--against HEAD, the pre-commit gate (mantahostels#1224, mantahostels#1834)", () => {
	useMainRepo();

	describe("the admissibility prompt", () => {
		it("stays silent when the commit does not grow the pool", () => {
			pool(CAP - 5000);
			baseline();
			const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
			stage("CLAUDE.md", before - 200);
			expect(gate().stderr).not.toContain("ADMISSIBILITY");
		});

		it("stays silent when nothing pool-related is staged", () => {
			pool(CAP - 5000);
			baseline();
			fs.writeFileSync(path.join(dir, "unrelated.md"), "x");
			git("add", "--", "unrelated.md");
			expect(gate().stderr).not.toContain("ADMISSIBILITY");
		});

		it("stays silent when only a skill description grows, not a pool file", () => {
			pool(CAP - 5000);
			skill("a-skill", "x".repeat(20));
			baseline();
			const was = run("--json").json().total;
			const at = path.join(dir, ".claude", "skills", "a-skill", "SKILL.md");
			const before = fs.readFileSync(at, "utf8");
			fs.writeFileSync(at, before.replace("x".repeat(20), "x".repeat(500)));
			git("add", "--", ".claude/skills/a-skill/SKILL.md");
			expect(run("--json").json().total).toBeGreaterThan(was);
			expect(gate().stderr).not.toContain("ADMISSIBILITY");
		});

		it("still fires alongside a refusal, and does not change the outcome", () => {
			pool(CAP - 100);
			baseline();
			const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
			stage("CLAUDE.md", before + 200);
			const r = gate("--json");
			expect(r.json().outcome).toBe("FAIL");
			expect(gate().stderr).toContain("ADMISSIBILITY");
		});
	});
});
