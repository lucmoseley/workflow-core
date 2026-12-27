// @vitest-environment node
// #5872
// code-edges loads: ./check-gates.js
// code-edges loads: ./check-issue-labels.js
// code-edges loads: ./check-issue-orphans.js
// code-edges loads: ./check-open-maps.js
// code-edges loads: ./check-stale-claims.js
// code-edges loads: ./pick-next.js
// code-edges loads: ./retire-stale-containers.js

import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildPrintedAnswer } from "./lib/gh-stub.ts";
import { buildFreshControl } from "./lib/refill-commands.js";
import { writeControlFile } from "./lib/refill-files.js";
import { buildShortlist, buildShortlistRow } from "./lib/shortlist-fake.ts";
import {
	ago,
	at,
	buildRaw,
	record,
	run,
	setUpStaleRun,
} from "./lib/stale-ticket-run-testkit.ts";

setUpStaleRun();

describe("stale-ticket-run", () => {
	it("prints a repo line per tracker and writes nothing on a dry run, its children run for real", async () => {
		const r = await run(["--dry-run"], { real: true });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^o\/a: \d+ takeable, oldest \d+ d, /m);
		expect(r.stdout).toMatch(/^o\/core: /m);
		expect(r.stdout).toContain("would: cleared: o/a#2 gated on o/a#8");
		expect(r.stdout).toMatch(/^C1 {2}o\/a#4 gate NO-OUTPUT/m);
		expect(r.stdout).not.toMatch(/o\/a#2 gate /);
		expect(r.stdout).toMatch(/^C5 {2}o\/a#6 NO-TAKES/m);
		expect(r.stdout).toContain("hub: refresh");
		expect(r.log).not.toMatch(/issue (comment|create|close|edit)/);
		expect(r.issueBody.calls()).toEqual([]);
		expect(fs.existsSync(record())).toBe(false);
	});

	it("strips a gate on a closed blocker, files the hub and appends one record row", async () => {
		const r = await run([]);
		expect(r.status).toBe(0);
		expect(r.issueBody.calls().join("\n")).toContain("replace 2");
		expect(r.log).toMatch(
			/issue comment 2 --repo o\/a --body Cleared by the daily stale-ticket run/,
		);
		expect(r.log).toContain("issue create");
		expect(r.log).toContain("Stale tickets: daily report");
		expect(r.log).toContain("--label origin:stale-run --label takes:triage");
		expect(r.log).toMatch(
			/label create origin:stale-run --repo o\/core --color EDEDED .* --force/,
		);
		const rows = fs.readFileSync(record(), "utf8").trim().split("\n");
		expect(rows).toHaveLength(1);
		const row = JSON.parse(rows[0]);
		expect(row.acts).toEqual([
			"cleared: o/a#2 gated on o/a#8, which has closed",
		]);
		expect(row.repoLines).toHaveLength(2);
		expect(row.listed.map((l: { key: string }) => l.key)).toEqual([
			"o/a#4:C1",
			"o/a#6:C5",
		]);
		expect(row.hub.number).toBe(77);
	});

	it("counts a served repo's never-picked days from its last tick (#8613)", async () => {
		const root = at("home", "a");
		const setServedRepos = (days: number, after: string[]) =>
			writeControlFile(
				{
					...buildFreshControl(root, [], 0),
					scope: { mode: "normal", repos: after, goal: null },
				},
				{
					source: "the panel",
					log: vi.fn(),
					now: () => Date.parse(ago(days)),
				},
			);
		vi.stubEnv("WFC_REFILL_DIR", at("refill"));
		setServedRepos(20, [root]);
		setServedRepos(15, []);
		setServedRepos(8, [root]);
		vi.unstubAllEnvs();
		const r = await run(["--dry-run"], {
			envelopes: {
				"pick-next.js": buildShortlist({ frontier: [buildShortlistRow()] }),
			},
			routes: {
				"repos/o/a/issues?state=open&per_page=100": buildPrintedAnswer(
					JSON.stringify([
						[buildRaw(5, "A takeable ticket", "", ["takes:implement"])],
					]),
				),
			},
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^o\/a: 1 takeable, oldest 30 d, served$/m);
		expect(r.stdout).toContain("o/a#5 takeable 8 d, never picked (claims: 0)");
	});

	it("warns where the scope record would not read (#8613)", async () => {
		fs.mkdirSync(at("refill", ".refill-scope-changes.jsonl"), {
			recursive: true,
		});
		const r = await run(["--dry-run"]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			".refill-scope-changes.jsonl would not read, so never-picked days count time a repo was not served",
		);
	});

	it("exits 1 when the host checkout resolves no tracker", async () => {
		fs.writeFileSync(at("home", "core", ".claude", "workflow-core.json"), "{}");
		const r = await run(["--dry-run"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("stale-ticket run: no tracker resolves for");
	});

	it("refuses an unknown argument", async () => {
		const r = await run(["--bogus"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage: node");
	});
});
