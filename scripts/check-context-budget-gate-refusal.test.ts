// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baseline,
	CAP,
	dir,
	gate,
	INJECTION_CAP,
	injector,
	pool,
	SCRIPT,
	shedRegister,
	stage,
	stageInjector,
	useMainRepo,
} from "./lib/context-budget-tree-testkit.ts";
import { PROFILES } from "./lib/fault-profiles.js";
import { runInProcess } from "./lib/run-in-process.js";

describe("--against HEAD, the pre-commit gate (mantahostels#1224, mantahostels#1834)", () => {
	useMainRepo();

	it("names the delta for a surface HEAD was already over cap on", () => {
		pool(CAP + 500);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 300);
		const r = gate("--json");
		expect(r.status).toBe(1);
		const f = r.json().findings[0];
		expect(f.tag).toBe("NEW-FAULT");
		expect(f.base).toBe(CAP + 500);
		expect(f.delta).toBe(300);
		expect(gate().stderr).toContain(
			`HEAD had ${CAP + 500} B, so this commit adds 300 B.`,
		);
	});

	it("prints no delta beside a finding that measures nothing", () => {
		pool(CAP - 5000);
		baseline();
		const envelope = JSON.parse(
			runInProcess(SCRIPT, ["--root", dir, "--json"]).stdout,
		);
		const { measure } = PROFILES["context-budget"];
		if (!measure) throw new Error("the context-budget profile has no measure");
		expect(
			measure({ tag: "UNPARSEABLE-SETTINGS" }, "findings", envelope),
		).toBeUndefined();
	});

	it("carries the baseline and the delta as finding data, not prose alone", () => {
		pool(CAP - 100);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 200);
		const r = gate("--json");
		expect(r.status).toBe(1);
		const f = r.json().findings[0];
		expect(f.tag).toBe("NEW-FAULT");
		expect(f.base).toBe(CAP - 100);
		expect(f.delta).toBe(200);
	});

	it("measures the injection surface against its own baseline, not the pool's", () => {
		pool(CAP - 5000);
		injector(INJECTION_CAP - 1);
		baseline();
		stageInjector(INJECTION_CAP + 300);
		const r = gate("--json");
		expect(r.status).toBe(1);
		const f = r.json().findings[0];
		expect(f.base).toBe(INJECTION_CAP - 1);
		expect(f.delta).toBe(301);
	});

	it("names the shed-candidate list in the refusal", () => {
		pool(CAP - 100);
		shedRegister();
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 200);
		expect(gate().stderr).toContain(
			"Candidates: docs/research/always-loaded-shed-candidates.md.",
		);
	});

	it("names no shed-candidate list where the host keeps none", () => {
		pool(CAP - 100);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 200);
		const r = gate();
		expect(r.stderr).toContain("ALWAYS-LOADED POOL");
		expect(r.stderr).not.toContain("Candidates:");
	});

	it("names the mantahostels#1220 escape in the refusal, on both capped surfaces", () => {
		pool(CAP - 100);
		baseline();
		const before = fs.statSync(path.join(dir, "CLAUDE.md")).size;
		stage("CLAUDE.md", before + 200);
		expect(gate().stderr).toContain(
			"unpayable-correction trigger (mantahostels#1220)",
		);
	});
});
