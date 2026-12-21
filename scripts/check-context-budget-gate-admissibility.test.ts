// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baseline,
	CAP,
	dir,
	gate,
	pool,
	run,
	stage,
	useMainRepo,
	VOICE_PATH,
} from "./lib/context-budget-tree-testkit.ts";

describe("--against HEAD, the pre-commit gate (mantahostels#1224, mantahostels#1834)", () => {
	useMainRepo();

	describe("the admissibility prompt", () => {
		it("prints when a commit grows the pool, even inside the cap, and does not gate", () => {
			pool(CAP - 5000);
			baseline();
			const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
			stage("CLAUDE.md", before + 2000);
			const r = gate();
			expect(r.stderr).toContain("ADMISSIBILITY");
			expect(r.stderr).toContain("What already covers this need, and why");
			expect(r.stderr).toContain(
				".claude/skills/pressure-test/SKILL.md step 1",
			);
			expect(r.status).toBe(0);
			expect(gate("--json").json().added).toEqual([]);
		});

		it("charges the double-loaded file twice, as the cap does", () => {
			pool(CAP - 5000);
			baseline();
			const at = path.join(dir, VOICE_PATH);
			const was = run("--json").json().admissibility[0].bytes;
			stage(VOICE_PATH, fs.statSync(at).size + 100);
			expect(run("--json").json().admissibility[0].bytes - was).toBe(200);
			expect(gate().stderr).toContain("ADMISSIBILITY");
		});

		it("carries the pool files' own baseline and growth", () => {
			pool(CAP - 5000);
			baseline();
			const was = run("--json").json().admissibility[0].bytes;
			const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
			stage("CLAUDE.md", before + 2000);
			expect(gate().stderr).toContain(
				`HEAD had ${was} B, so this commit adds 2000 B.`,
			);
			const note = gate("--json")
				.json()
				.findings.find((f: { tag: string }) => f.tag === "NEW-NOTE");
			expect(note.base).toBe(was);
			expect(note.delta).toBe(2000);
		});
	});
});
