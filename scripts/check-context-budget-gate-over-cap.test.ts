// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baseline,
	buildPoolText,
	CAP,
	dir,
	gate,
	git,
	INJECTION_CAP,
	injector,
	pool,
	run,
	shedRegister,
	stage,
	stageInjector,
	useMainRepo,
} from "./lib/context-budget-tree-testkit.ts";

describe("--against HEAD, the pre-commit gate (mantahostels#1224, mantahostels#1834)", () => {
	useMainRepo();

	it("WARNs rather than FAILs an over-cap pool this commit did not increase, listing it as inherited rather than added", () => {
		pool(CAP + 500);
		baseline();
		fs.writeFileSync(path.join(dir, "unrelated.md"), "x");
		git("add", "--", "unrelated.md");
		const r = gate("--json");
		expect(r.json().outcome).toBe("WARN");
		expect(r.json().added).toEqual([]);
		expect(r.json().inherited[0]).toContain("always-loaded pool");
		expect(r.status).toBe(0);
	});

	it("passes a commit that sheds bytes while still over cap", () => {
		pool(CAP + 500);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before - 200);
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.json().inherited).toHaveLength(1);
		expect(r.json().outcome).toBe("WARN");
		expect(r.status).toBe(0);
	});

	it("FAILs a commit that adds to the injected docs, naming their own audit", () => {
		pool(CAP - 5000);
		injector(INJECTION_CAP - 1);
		shedRegister();
		baseline();
		stageInjector(INJECTION_CAP + 300);
		const r = gate("--json");
		expect(r.json().outcome).toBe("FAIL");
		expect(r.json().added[0]).toContain(
			`injected tracker docs are ${INJECTION_CAP + 300} B`,
		);
		expect(r.status).toBe(1);
		expect(gate().stderr).toContain("#1268");
	});

	it("ignores an over-cap worktree the commit has not staged", () => {
		pool(CAP - 100);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		fs.writeFileSync(
			path.join(dir, "CLAUDE.md"),
			buildPoolText("CLAUDE.md", before + 500),
		);
		expect(gate("--json").json().added).toEqual([]);
		expect(gate("--json").status).toBe(0);
		expect(run("--json").json().outcome).toBe("WARN");
	});
});
