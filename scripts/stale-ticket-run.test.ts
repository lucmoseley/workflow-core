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
import { describe, expect, it } from "vitest";
import {
	at,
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
