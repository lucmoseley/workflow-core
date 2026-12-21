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
	shedRegister,
	stage,
	useMainRepo,
} from "./lib/context-budget-tree-testkit.ts";

describe("--against HEAD, the pre-commit gate (mantahostels#1224, mantahostels#1834)", () => {
	useMainRepo();

	it("FAILs a commit landing exactly ON the cap, saying exactly at rather than 0 B over", () => {
		pool(CAP - 100);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 100);
		const r = gate("--json");
		expect(r.json().added).toHaveLength(1);
		expect(r.json().outcome).toBe("FAIL");
		expect(r.status).toBe(1);
		expect(r.json().added[0]).toContain("exactly at");
		expect(r.json().added[0]).not.toContain("0 B over");
	});

	it("raises nothing at exactly the cap when the commit did not grow it", () => {
		pool(CAP);
		baseline();
		fs.writeFileSync(path.join(dir, "unrelated.md"), "x");
		git("add", "--", "unrelated.md");
		expect(gate("--json").json().added).toEqual([]);
		expect(gate("--json").status).toBe(0);
	});

	it("prints the surface and the shed candidates on a WARN, not just a count", () => {
		pool(CAP + 500);
		shedRegister();
		baseline();
		fs.writeFileSync(path.join(dir, "unrelated.md"), "x");
		git("add", "--", "unrelated.md");
		const r = gate();
		expect(r.stderr).toContain("500 B over");
		expect(r.stderr).toContain("always-loaded-shed-candidates.md");
	});
});
