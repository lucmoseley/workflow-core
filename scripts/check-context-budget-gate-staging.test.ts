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
	totalIn,
	useMainRepo,
	VOICE_PATH,
} from "./lib/context-budget-tree-testkit.ts";

describe("--against HEAD, the pre-commit gate (mantahostels#1224, mantahostels#1834)", () => {
	useMainRepo();

	it("passes an increase that leaves the pool inside its cap", () => {
		pool(CAP - 5000);
		baseline();
		stage("CLAUDE.md", 2000);
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("reads a commit dropping the style's import as shedding its second copy (#2034)", () => {
		pool(CAP - 100);
		baseline();
		const voice = fs.statSync(path.join(dir, VOICE_PATH)).size;
		const size = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", size + 200);
		expect(gate("--json").status).toBe(1);
		fs.writeFileSync(path.join(dir, "CLAUDE.md"), "x".repeat(size + 200));
		git("add", "--", "CLAUDE.md");
		const r = gate("--json");
		expect(r.json().added).toEqual([]);
		expect(r.status).toBe(0);
		expect(run("--json").json().total).toBe(CAP - 100 + 200 - voice);
	});

	it("counts a staged name-only override as a shed, not a growth", () => {
		const desc = "z".repeat(600);
		skill("fat-desc", desc);
		pool(CAP - 200);
		baseline();
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({ skillOverrides: { "fat-desc": "name-only" } }),
		);
		git("add", "--", ".claude/settings.json");
		const r = gate("--json");
		expect(r.json().outcome).toBe("OK");
		expect(r.status).toBe(0);
	});

	it("reads the overrides from git at the revision, never from disk", () => {
		const desc = "z".repeat(600);
		skill("fat-desc", desc);
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({ skillOverrides: {} }),
		);
		pool(CAP - 200);
		baseline();
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({ skillOverrides: { "fat-desc": "name-only" } }),
		);
		const fromGit = totalIn(gate("--json").json().inherited[0]);
		const fromDisk = run("--json").json();
		expect(fromGit - fromDisk.total).toBe(desc.length);
		expect(fromDisk.descriptions.ownBytes).toBe(0);
	});

	it("refuses a commit that stages settings which will not parse, reporting BROKEN and naming the settings file", () => {
		skill("fat-desc", "z".repeat(600));
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({ skillOverrides: { "fat-desc": "name-only" } }),
		);
		pool(CAP - 200);
		baseline();
		fs.writeFileSync(path.join(dir, ".claude", "settings.json"), "{ nope");
		git("add", "--", ".claude/settings.json");
		const r = gate();
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("BROKEN");
		expect(r.stderr).toContain(".claude/settings.json");
	});

	it("FAILs a commit that adds bytes to a pool at its cap, as a NEW-FAULT stating the pool size", () => {
		pool(CAP - 100);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 200);
		const r = gate("--json");
		expect(r.json().outcome).toBe("FAIL");
		expect(r.json().findings[0].tag).toBe("NEW-FAULT");
		expect(r.json().added[0]).toContain(`always-loaded pool is ${CAP + 100} B`);
		expect(r.status).toBe(1);
	});

	it("names HEAD's own total and the bytes this commit adds", () => {
		pool(CAP - 100);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 200);
		const r = gate();
		expect(r.status).toBe(1);
		const at = r.stderr.indexOf("are NOT in HEAD");
		expect(at, "the gate did not refuse").toBeGreaterThan(-1);
		const lines = r.stderr.slice(at).split("\n");
		expect(lines[1]).toContain("always-loaded pool is");
		expect(lines[2]).toBe(
			`  HEAD had ${CAP - 100} B, so this commit adds 200 B.`,
		);
	});
});
