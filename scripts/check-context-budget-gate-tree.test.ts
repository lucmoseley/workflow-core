// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	agent,
	baseline,
	CAP,
	dir,
	gate,
	git,
	INJECTION_CAP,
	injector,
	pool,
	run,
	SPARE_PATH,
	shedRegister,
	skill,
	stageInjector,
	totalIn,
	useMainRepo,
} from "./lib/context-budget-tree-testkit.ts";

describe("--against HEAD, the pre-commit gate (mantahostels#1224, mantahostels#1834)", () => {
	useMainRepo();

	it("measures the staged text module, not the working tree's", () => {
		pool(CAP - 5000);
		injector(INJECTION_CAP - 1);
		shedRegister();
		baseline();
		stageInjector(INJECTION_CAP + 300);
		injector(INJECTION_CAP - 1);
		expect(gate("--json").json().outcome).toBe("FAIL");
	});

	it("agrees with report mode on both totals over one tree", () => {
		pool(CAP - 5000);
		skill("house-thing", "one two three");
		agent("scout", "abcde");
		injector(30_000);
		baseline();
		const j = gate("--json").json();
		expect(j.indexSummary).toBe(run("--json").json().summary);
		expect(j.baselineSummary).toBe(j.indexSummary);
	});

	it("follows a symlinked pool file whose target is materialised too", () => {
		pool(CAP - 5000);
		const held = path.join(dir, ".agents", "skills");
		fs.mkdirSync(held, { recursive: true });
		fs.writeFileSync(path.join(held, "real-claude.md"), "x".repeat(4000));
		fs.rmSync(path.join(dir, "CLAUDE.md"));
		fs.symlinkSync(
			path.join(".agents", "skills", "real-claude.md"),
			path.join(dir, "CLAUDE.md"),
		);
		baseline();
		const j = gate("--json").json();
		expect(j.outcome).toBe("OK");
		expect(j.indexSummary).toBe(run("--json").json().summary);
	});

	it("is BROKEN, not followed, when a capped symlink escapes the tree", () => {
		pool(CAP - 5000);
		const outside = path.join(dir, "real-claude.md");
		fs.writeFileSync(outside, "x".repeat(4000));
		fs.rmSync(path.join(dir, "CLAUDE.md"));
		fs.symlinkSync(outside, path.join(dir, "CLAUDE.md"));
		baseline();
		const r = gate("--json");
		expect(r.json().outcome).toBe("BROKEN");
		expect(r.json().summary).toContain("outside the materialised tree");
		expect(r.status).toBe(2);
	});

	it("reads a capped file missing from the index as bytes this commit shed", () => {
		pool(CAP - 100);
		baseline();
		git("rm", "-q", "--cached", "--", SPARE_PATH);
		const r = gate("--json");
		expect(r.status).toBe(0);
		expect(r.json().outcome).not.toBe("BROKEN");
	});

	it("refuses a first commit over the cap, against the empty tree", () => {
		pool(CAP + 500);
		git("add", "-A");
		const r = gate("--json");
		expect(r.json().outcome).toBe("FAIL");
		expect(r.status).toBe(1);
	});

	it("charges an own skill's description to the pool, and a vendored one to nothing", () => {
		pool(CAP - 9);
		baseline();
		skill("house-thing", "abcdefghij");
		skill("vendored-thing", "abcdefghij", true);
		git("add", "-A");
		const r = gate("--json");
		expect(totalIn(r.json().added[0])).toBe(CAP - 9 + 10);
	});

	it("charges nothing for a staged skill the model cannot invoke", () => {
		pool(CAP - 9);
		baseline();
		skill("house-thing", "abcdefghij");
		skill("house-dead", "abcdefghij", false, true);
		git("add", "-A");
		const r = gate("--json");
		expect(totalIn(r.json().added[0])).toBe(CAP - 9 + 10);
	});

	it("refuses nothing when a commit enables a plugin, priced or unpriced", () => {
		pool(CAP - 1000);
		fs.writeFileSync(
			path.join(dir, ".claude", "plugin-context-cost.json"),
			JSON.stringify({ plugins: { "a@m": { tokens: 529 } } }),
		);
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({ enabledPlugins: { "a@m": false } }),
		);
		baseline();
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({ enabledPlugins: { "a@m": true, "unpriced@m": true } }),
		);
		git("add", "--", ".claude/settings.json");
		const r = gate("--json");
		expect(r.status).toBe(0);
		expect(r.json().added ?? []).toEqual([]);
	});
});
