// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commandOf, issuesIn } from "./lib/dispatch-ledger.js";
import {
	daysAgo,
	expectGraphqlReadsOnly,
	type Fixture,
	installPickNextHarness,
	kit,
	restCalls,
	run,
} from "./lib/pick-next-testkit.ts";
import { present } from "./lib/present-testkit.ts";
import type { RetroLaunch } from "./lib/retro-bundles.js";
import { runInProcess } from "./lib/run-in-process.js";
import { read as readSelectionMarker } from "./lib/selection-marker.js";
import { bodyHash, writeEntry } from "./lib/write-set-cache.js";

installPickNextHarness();

describe("why each frontier issue did not launch, and the open tally (#591)", () => {
	const here = (fx: Fixture, args: string[] = []) =>
		run(fx, args, { ownRepo: true });
	const warm = (
		number: number,
		body: string,
		fields: Record<string, unknown>,
	) =>
		writeEntry(present(kit.repoRoot), {
			issue: number,
			bodyHash: bodyHash(body),
			trackedAtDerive: [],
			sizeBand: "M",
			gist: "what it does",
			...fields,
		});

	it("fills every reason the script can know, with its detail", async () => {
		kit.oracleSessions = ["self", "worker"];
		kit.oracleNames = { worker: "Implement 900" };
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		warm(2, "two", { writeSet: ["scripts/a.js"] });
		warm(3, "three", { writeSet: ["scripts/held.js"] });
		const j = (
			await here(
				{
					issues: [
						{ number: 1, body: "one", labels: ["takes:implement"] },
						{ number: 2, body: "two", labels: ["takes:implement"] },
						{ number: 3, body: "three", labels: ["takes:implement"] },
						{ number: 4, labels: ["takes:human"] },
					],
					heldFiles: { "scripts/held.js": "worker" },
				},
				["--json"],
			)
		).json();
		expect(j.notLaunched).toEqual([
			{
				number: 2,
				reason: "shares a file",
				detail: { with: 1, file: "scripts/a.js", provisional: true },
			},
			{
				number: 3,
				reason: "file held by a running session",
				detail: {
					files: ["scripts/held.js"],
					session: "Implement 900",
					sessionId: "worker",
				},
			},
			{ number: 4, reason: "no command", detail: { takes: ["human"] } },
		]);
	});

	const retro = "Standalone: retro-sweep finding (#948)";

	const guardSessionKeys = (lines: string[], frontier: number) => {
		const transcript = path.join(kit.dir, "guard-transcript.jsonl");
		const text = [
			...lines,
			`Wave 1 of 2 — frontier ${frontier}: ${frontier - 1} dispatched + 0 disqualified + 0 no command + 1 pending band read.`,
			"**Admission cut:** none.",
		].join("\n");
		fs.writeFileSync(
			transcript,
			`${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } })}\n`,
		);
		const env: NodeJS.ProcessEnv = {
			...process.env,
			WFC_REPO_ROOT: kit.repoRoot as string,
		};
		const r = runInProcess(
			path.resolve(__dirname, "guard-selection-sum.js"),
			[],
			{
				stdin: JSON.stringify({
					session_id: kit.oracleSelfId,
					transcript_path: transcript,
				}),
				env,
			},
		);
		expect(r.stdout.trim(), "the guard must pass the wave-1 turn").toBe("");
		return readSelectionMarker(present(kit.repoRoot), kit.oracleSelfId)?.wave
			?.keys;
	};
	const nineFindings = () =>
		Array.from({ length: 9 }, (_, k) => ({
			number: 10 + k,
			body: retro,
			labels: ["takes:triage"],
		}));
	const nineBundled = [
		[10, 11, 12, 13, 14],
		[15, 16, 17, 18],
	];

	it("prints each bundle's line and prompt and carries both in --json, so every reader gets its issues back (#1195, #1206)", async () => {
		const fixture = {
			issues: nineFindings(),
		};
		const bundles: RetroLaunch[] = (await here(fixture, ["--json"])).json()
			.retroBundles;
		const out = (await here(fixture)).out;
		const lines = out
			.split("\n")
			.filter((l) => /^\s+\*\*[\d, ]+\*\* - takes:triage/.test(l));
		expect(guardSessionKeys(lines, 9)).toEqual(
			nineBundled.map((b) => b.join(",")),
		);
		expect(lines.map((l) => l.match(/· (\S+) {4}→ "(.*)"$/)?.slice(1))).toEqual(
			bundles.map((b) => [b.model, b.prompt]),
		);
		expect(bundles.map((b) => issuesIn(b.prompt))).toEqual(nineBundled);
		for (const b of bundles) {
			expect(b.prompt).toContain(
				"one decision, one round comment and one brief per issue",
			);
			expect(commandOf(b.prompt)).toBe("triage");
			expect(b.model).toBe("opus");
		}
	});

	it("never drops a non-retro issue for a file a retro finding names (#1105)", async () => {
		warm(1, retro, { writeSet: ["scripts/a.js"], sizeBand: "small" });
		warm(2, "two", { writeSet: ["scripts/a.js"], sizeBand: "small" });
		const j = (
			await here(
				{
					issues: [
						{ number: 1, body: retro, labels: ["takes:triage"] },
						{ number: 2, body: "two", labels: ["takes:implement"] },
					],
				},
				["--json"],
			)
		).json();
		expect(j.conflictGraph.proposed).toEqual([2]);
		expect(j.conflictGraph.mergeable).toEqual([]);
		expect(j.dispatchableFloor).toBe(2);
		expect(j.notLaunched).toEqual([]);
	});

	it("tallies the open issues by the EXCLUDED table's own categories", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["takes:implement"] },
				{ number: 2, labels: ["takes:implement"] },
				{ number: 3, labels: ["takes:implement"] },
				{ number: 4, labels: ["takes:implement"] },
				{ number: 5, labels: ["takes:implement"] },
				{ number: 6, labels: ["takes:implement"], assignees: ["me"] },
				{ number: 7, labels: ["takes:children"] },
				{ number: 8, labels: ["takes:implement"], parent: 7 },
			],
			deps: {
				2: [{ number: 99, state: "open" }],
				3: [{ number: 99, state: "open" }],
				4: [{ number: 99, state: "open" }],
				5: [{ number: 99, state: "open" }],
			},
			claims: { 6: "self" },
		});
		const excluded = r.out.split("\nEXCLUDED\n")[1].split("\nNOT PROPOSED")[0];
		expect(excluded.match(/blocked by/g)).toHaveLength(4);
		expect(excluded.match(/claimed by/g)).toHaveLength(1);
		expect(excluded.match(/container —/g)).toHaveLength(1);
		expect(r.out).toMatch(
			/open tally +8 open, 2 frontier, 4 blocked, 1 claimed \(#6\), 1 container \(#7\)\n/,
		);
	});

	it("carries the tally in --json with every number, however many", async () => {
		const j = (
			await run(
				{
					issues: [1, 2, 3, 4, 5].map((number) => ({
						number,
						labels: ["takes:implement"],
					})),
					deps: Object.fromEntries(
						[2, 3, 4, 5].map((n) => [n, [{ number: 99, state: "open" }]]),
					),
				},
				["--json"],
			)
		).json();
		expect(j.openTally.open).toBe(5);
		expect(j.openTally.frontier).toBe(1);
		expect(
			j.openTally.categories.find(
				(c: { category: string }) => c.category === "blocked",
			),
		).toEqual({ category: "blocked", count: 4, numbers: [2, 3, 4, 5] });
	});

	it("prints the NOT PROPOSED block, and --json carries every row past its print cap", async () => {
		const issues = Array.from({ length: 25 }, (_, n) => ({
			number: n + 1,
			labels: ["takes:human"],
		}));
		const r = await run({ issues });
		expect(r.out).toMatch(
			/\nNOT PROPOSED \(25\)[^\n]*\n\n {2}no command:\n {4}#1 {2}human\n/,
		);
		const j = (await run({ issues }, ["--json"])).json();
		expect(j.notLaunched).toHaveLength(25);
	});
});

describe("advisory only", () => {
	it("issues nothing but gh api GETs — no method, no write subcommand", async () => {
		const r = await run({
			issues: [{ number: 1, labels: ["urgent"] }, { number: 2 }],
			timeline: {
				1: [{ label: "urgent", created_at: daysAgo(1), actor: "someone" }],
			},
		});
		for (const call of r.calls()) {
			expect(call.split(" ")[0]).toBe("api");
			expect(call).not.toMatch(/(^|\s)(-X|--method)(\s|$)/);
		}
		expect(restCalls(r.calls()).join("\n")).not.toMatch(/labels/);
		expectGraphqlReadsOnly(r.calls());
		expect(r.out).toMatch(/nothing here was written back to the tracker/);
	});

	it("emits the same frontier as JSON, with the reasons for each exclusion", async () => {
		const r = await run(
			{
				issues: [{ number: 1 }, { number: 2, assignees: ["someone"] }],
				claims: { 2: "self" },
			},
			["--json"],
		);
		const j = r.json();
		expect(j.frontier.map((f: { number: number }) => f.number)).toEqual([1]);
		expect(j.excluded).toEqual([
			{ number: 2, title: "issue 2", reason: "claimed by someone" },
		]);
		expect(j.degraded).toEqual([]);
	});

	it("refuses a flag given as another flag's value, naming the flag that needs a value (#920)", async () => {
		const r = await run({ issues: [{ number: 1 }] }, ["--goal", "--json"]);
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/--goal needs a value/);
	});

	it("caps the printed shortlist with --limit without hiding the true count", async () => {
		const r = await run(
			{ issues: [{ number: 1 }, { number: 2 }, { number: 3 }] },
			["--limit", "2"],
		);
		expect(r.order()).toEqual([1, 2]);
		expect(r.out).toMatch(/TAKEABLE NOW: 3\s+\(showing 2\)/);
	});
});
