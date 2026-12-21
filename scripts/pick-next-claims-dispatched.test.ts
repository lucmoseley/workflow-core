// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	installPickNextHarness,
	kit,
	roots,
	run,
	writeJobState,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("issues the launcher has already dispatched", () => {
	it("holds a recently dispatched issue out of the frontier", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			dispatched: [{ issues: [2], prompt: "/implement 2" }],
		});
		expect(r.order()).toEqual([1]);
	});

	it("prints the block, the launcher's window and the --force way past it", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			dispatched: [{ issues: [2] }],
		});
		expect(r.out).toContain("ALREADY DISPATCHED (1)");
		expect(r.out).toContain("1h after launching it");
		expect(r.out).toContain("scripts/dispatch-sessions.js --force");
	});

	it("takes the excluded issue out of the frontier count the summary prints", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			dispatched: [{ issues: [2] }],
		});
		expect(r.out).toMatch(/frontier\s+1 —/);
		expect(r.out).toMatch(/dispatched\s+1 held out on a launch in the last 1h/);
	});

	it("carries the ledger read into --json, window and all", async () => {
		const r = await run(
			{
				issues: [{ number: 2 }],
				dispatched: [{ issues: [2], prompt: "/implement 2" }],
			},
			["--json"],
		);
		const d = r.json().alreadyDispatched;
		expect(d.windowHours).toBe(1);
		expect(d.degraded).toBeNull();
		expect(d.issues).toHaveLength(1);
		expect(d.issues[0]).toMatchObject({ number: 2, prompt: "/implement 2" });
	});

	describe("whether the dispatched launch's own job is still alive (mantahostels#3488)", () => {
		it("reads live off a working job the oracle still lists", async () => {
			kit.oracleSessions = ["self", "worker1"];
			writeJobState("job1", { state: "working", sessionId: "worker1" });
			const r = await run(
				{
					issues: [{ number: 2 }],
					dispatched: [{ issues: [2], jobId: "job1" }],
				},
				["--json"],
			);
			expect(r.json().alreadyDispatched.issues[0].liveness).toBe("live");
		});

		it("prints live in the text table's liveness column", async () => {
			kit.oracleSessions = ["self", "worker1"];
			writeJobState("job1", { state: "working", sessionId: "worker1" });
			const r = await run({
				issues: [{ number: 2 }],
				dispatched: [{ issues: [2], jobId: "job1" }],
			});
			expect(r.out).toMatch(/^ {2}#2\s.*\blive\b/m);
		});

		it("reads unknown, never live, where the job id names no readable job record", async () => {
			kit.oracleSessions = ["self"];
			writeJobState("job1", { state: "working", sessionId: "worker1" });
			const r = await run(
				{
					issues: [{ number: 2 }],
					dispatched: [{ issues: [2], jobId: "ghost" }],
				},
				["--json"],
			);
			expect(r.json().alreadyDispatched.issues[0].liveness).toBe("unknown");
			expect(r.json().alreadyDispatched.issues[0].livenessWhy).toMatch(/ghost/);
		});
	});

	it("excludes nothing on a ledger it cannot read, and says so", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			dispatchLedgerUnreadable: true,
		});
		expect(r.order()).toEqual([1, 2]);
		expect(r.out).toContain("DISPATCH LEDGER DEGRADED");
		expect(r.out).toMatch(/dispatched\s+unknown \(/);
	});

	it("says nothing at all when no launch has ever been recorded", async () => {
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).not.toContain("ALREADY DISPATCHED");
		expect(r.out).not.toContain("DISPATCH LEDGER DEGRADED");
		expect(r.out).toMatch(/dispatched\s+0 held out on a launch in the last 1h/);
	});

	describe("keyed on issue and command (#752)", () => {
		it("re-admits an issue relabelled to a different command since its launch", async () => {
			const r = await run({
				issues: [{ number: 2, labels: ["takes:wayfinder"] }],
				dispatched: [{ issues: [2], prompt: "/triage 2" }],
			});
			expect(r.order()).toEqual([2]);
			expect(r.out).not.toContain("ALREADY DISPATCHED");
		});
	});
});

describe("what the mantahostels#1528 review caught", () => {
	it("prints a held issue once, under its own block and not under EXCLUDED", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			dispatched: [{ issues: [2] }],
		});
		const excluded = r.out.split("\nEXCLUDED\n")[1] ?? "";
		expect(r.out).toContain("ALREADY DISPATCHED (1)");
		expect(excluded).not.toMatch(/^#2\s/m);
		expect(excluded).toContain("1 more excluded as already dispatched");
	});

	it("counts only the dispatch-held issues in --json, not every ledger hit", async () => {
		kit.oracleSessions = ["self", "s1"];
		const r = await run(
			{
				issues: [{ number: 2, assignees: ["someone"] }, { number: 3 }],
				claims: { 2: "s1" },
				dispatched: [{ issues: [2, 3] }],
			},
			["--json"],
		);
		expect(
			r
				.json()
				.alreadyDispatched.issues.map((i: { number: number }) => i.number),
		).toEqual([3]);
	});

	it("reads the ledger WFC_DISPATCH_ROOT names, as the launcher does", async () => {
		const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "pick-next-led-"));
		roots.push(elsewhere);
		fs.mkdirSync(
			path.join(elsewhere, ".claude", "tmp", "markers", ".pick-next"),
			{ recursive: true },
		);
		fs.writeFileSync(
			path.join(
				elsewhere,
				".claude",
				"tmp",
				"markers",
				".pick-next",
				"dispatched.jsonl",
			),
			`${JSON.stringify({
				ts: new Date().toISOString(),
				issues: [2],
				model: "opus",
				prompt: "/implement 2",
				session: "gone",
			})}\n`,
		);
		vi.stubEnv("WFC_DISPATCH_ROOT", elsewhere);
		const r = await run({ issues: [{ number: 1 }, { number: 2 }] });
		expect(r.order()).toEqual([1]);
		expect(r.out).toContain("ALREADY DISPATCHED (1)");
	});
});
