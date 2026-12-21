// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	installPickNextHarness,
	kit,
	run,
	sessionProcs,
	stubRepo,
} from "./lib/pick-next-testkit.ts";
import { present } from "./lib/present-testkit.ts";
import { bodyHash, writeEntry } from "./lib/write-set-cache.js";

installPickNextHarness();

describe("the run summary (mantahostels#1001)", () => {
	const block = (out: string) =>
		out.split("RUN SUMMARY")[1]?.split("\nAdvisory only")[0] ?? "";

	it("carries the frontier count, the admission verdict and the shortlist size", async () => {
		const r = await run({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
				{ number: 3, body: "three" },
			],
		});
		expect(block(r.out)).toMatch(/open issues +3/);
		expect(block(r.out)).toMatch(/frontier +3/);
		expect(block(r.out)).toMatch(/admission +START ONE NOW/);
	});

	it("gives the frontier, never the --limit slice, as the accounting denominator", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
					{ number: 3, body: "three" },
				],
			},
			["--limit", "1"],
		);
		expect(block(r.out)).toMatch(/frontier +3 /);
		expect(block(r.out)).toMatch(/shown +1/);
	});

	it("names the frontier issues whose takes: label is missing or doubled", async () => {
		const r = await run({
			issues: [
				{ number: 1, body: "one", labels: [] },
				{ number: 2, body: "two", labels: ["takes:implement", "takes:triage"] },
				{ number: 3, body: "three", labels: ["takes:implement"] },
			],
		});
		expect(block(r.out)).toMatch(
			/labelling +#1 \(none\), #2 \(implement\+triage\)/,
		);
		expect(block(r.out)).toMatch(/check-issue-labels\.js/);
		const labelling = block(r.out)
			.split("\n")
			.find((l) => l.includes("labelling"));
		expect(labelling).not.toMatch(/#3/);
	});

	it("says nothing about labelling when every frontier issue carries one value", async () => {
		const r = await run({
			issues: [{ number: 1, body: "one", labels: ["takes:implement"] }],
		});
		expect(block(r.out)).not.toMatch(/labelling/);
	});

	it("reports the readiness-unknown count, and stays silent when there is none", async () => {
		const clean = await run({ issues: [{ number: 1, body: "one" }] });
		expect(block(clean.out)).not.toMatch(/degraded/);
		const r = await run({
			issues: [{ number: 1, body: "one" }],
			failDeps: [1],
		});
		expect(block(r.out)).toMatch(/degraded +1 readiness unknown/);
	});

	it("reports reclaimable sessions, which mean the headroom is understated", async () => {
		kit.oracleSessions = ["self", "done-one"];
		kit.oracleFinished = ["done-one"];
		const r = await run({ issues: [{ number: 1, body: "one" }] });
		expect(block(r.out)).toMatch(/reclaimable +1 /);
		expect(block(r.out)).toMatch(/headroom understated/);
	});

	it("splits the write-set cache into warm, provisional and to-derive", async () => {
		writeEntry(present(kit.repoRoot), {
			issue: 1,
			bodyHash: bodyHash("one"),
			writeSet: ["scripts/a.js"],
			trackedAtDerive: [],
			sizeBand: "small",
			gist: "what it does",
		});
		const r = await run(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
				],
			},
			[],
			{ ownRepo: true },
		);
		expect(block(r.out)).toMatch(
			/write-sets +1 warm, 1 provisional, 0 to derive/,
		);
	});

	it("carries every summary figure into --json, so a reader makes one read", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, body: "one", labels: [] },
					{ number: 2, body: "two", labels: ["takes:implement"] },
				],
			},
			["--json", "--limit", "1"],
		);
		const s = r.json().summary;
		expect(s.openIssues).toBe(2);
		expect(s.frontierCount).toBe(2);
		expect(s.shown).toBe(1);
		expect(s.admit).toBe(true);
		expect(s.degraded).toBe(0);
		expect(s.labelDefects).toEqual([{ number: 1, takes: [] }]);
		expect(s.writeSets).toEqual({ warm: 0, provisional: 0, cold: 0 });
	});

	it("prints a --limit-cut issue's label defect on the labelling row", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, body: "one", labels: ["takes:implement"] },
					{ number: 2, body: "two", labels: [] },
				],
			},
			["--limit", "1"],
		);
		expect(r.status).toBe(0);
		expect(block(r.out)).toMatch(/labelling +#2 \(none\)/);
		expect(block(r.out)).toMatch(/check-issue-labels\.js/);
	});

	it("prints the proposed set as a count, never as its numbers", async () => {
		stubRepo(["scripts/a.js", "scripts/b.js"]);
		const r = await run(
			{
				issues: [
					{ number: 1, body: "writes `scripts/a.js`" },
					{ number: 2, body: "writes `scripts/b.js`" },
				],
			},
			[],
			{ ownRepo: true },
		);
		const line = block(r.out)
			.split("\n")
			.find((l) => l.includes("proposed set"));
		expect(line).toMatch(/2 candidates/);
		expect(line).not.toMatch(/#1/);
	});

	it("names the admission figures as this run's, and sends the reader to re-read them", async () => {
		const r = await run({ issues: [{ number: 1, body: "one" }] });
		expect(block(r.out)).toMatch(
			/admission .*as of this run — re-read it with node scripts\/admission\.js/,
		);
	});

	it("holds, and says so, when the machine has no room", async () => {
		kit.oracleSessions = ["self", "other"];
		kit.psOut = sessionProcs("other").join("\n");
		kit.memAvailableKb = 200 * 1024;
		const r = await run({ issues: [{ number: 1, body: "one" }] }, ["--json"]);
		expect(r.status).toBe(0);
		expect(r.json().summary.admit).toBe(false);
	});

	it("drops the carrying parenthetical when the stranded count itself is unknown", async () => {
		kit.oracleSessions = ["self"];
		stubRepo(["scripts/dirty.js"]);
		const counted = await run({
			issues: [{ number: 1, body: "one" }],
			staleFiles: {
				a: { path: "scripts/dirty.js", sessionId: "dead-1", hoursAgo: 24 },
			},
		});
		expect(block(counted.out)).toMatch(
			/1 stranded claims \(1 carrying uncommitted work\)/,
		);

		kit.oracleFails = true;
		const r = await run({ issues: [{ number: 1, body: "one" }] });
		expect(block(r.out)).toMatch(/unknown stranded claims/);
		expect(block(r.out)).not.toMatch(/carrying uncommitted work/);
	});

	it("reports a failed reclaimable probe as unknown, never as silence a reader reads as zero", async () => {
		kit.oracleSelfId = "";
		kit.oracleSessions = ["self", "a"];
		kit.oracleFinished = ["a"];
		const r = await run({ issues: [{ number: 1, body: "one" }] });
		expect(block(r.out)).toMatch(/reclaimable +unknown \(/);
		expect(block(r.out)).toMatch(/CLAUDE_CODE_SESSION_ID/);
		const s = (
			await run({ issues: [{ number: 1, body: "one" }] }, ["--json"])
		).json().summary;
		expect(s.reclaimable).toBeNull();
		expect(s.reclaimableUnknown).toMatch(/CLAUDE_CODE_SESSION_ID/);
	});

	it("exits 0 on every summary above", async () => {
		const r = await run({ issues: [{ number: 1, body: "one" }] });
		expect(r.status).toBe(0);
	});
});
