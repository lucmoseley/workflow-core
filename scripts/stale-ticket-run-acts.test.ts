// @vitest-environment node
// #5872

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPrintedAnswer, buildRefusedAnswer } from "./lib/gh-stub.ts";
import {
	at,
	BODY_READ,
	NOW,
	record,
	run,
	setUpStaleRun,
} from "./lib/stale-ticket-run-testkit.ts";

setUpStaleRun();

describe("stale-ticket-run", () => {
	it("warns of a failed act, records only the acts that landed, and files the hub listing it as failed", async () => {
		const r = await run([], {
			routes: { [BODY_READ]: buildRefusedAnswer("gh refused") },
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"cleared: o/a#2 gated on o/a#8, which has closed — failed:",
		);
		const row = JSON.parse(fs.readFileSync(record(), "utf8").trim());
		expect(row.acts).toEqual([]);
		expect(row.hub.number).toBe(77);
		const hub = r.log.slice(r.log.indexOf("issue create"));
		expect(hub).toMatch(/## Restored this run\s+None\./);
		expect(hub).toMatch(
			/## Failed this run\s+The next run tries[^\n]*\s+- cleared: o\/a#2 gated on o\/a#8, which has closed — failed: /,
		);
		expect(hub).not.toContain("gh refused");
	});

	it("refreshes an open hub it would have closed when an act failed, every line disposed (#5931)", async () => {
		const disposed = ["o/a#4:C1", "o/a#6:C5"];
		fs.mkdirSync(at("refill"), { recursive: true });
		fs.writeFileSync(
			record(),
			`${JSON.stringify({
				date: NOW,
				repoLines: [],
				listed: [],
				owed: [],
				acts: [],
				filings: [],
				hub: { number: 40, keys: [] },
				disposed,
				gates: {},
			})}\n`,
		);
		const r = await run([], {
			routes: {
				[BODY_READ]: buildRefusedAnswer("gh refused"),
				"issue view 40 --repo o/core --json state": buildPrintedAnswer(
					JSON.stringify({ state: "OPEN" }),
				),
			},
		});
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("hub state unread");
		expect(r.stdout).toContain("hub: refresh");
		expect(r.log).not.toMatch(/issue close 40/);
		expect(r.log).toMatch(/## Failed this run/);
		const rows = fs.readFileSync(record(), "utf8").trim().split("\n");
		const row = JSON.parse(rows.at(-1) ?? "{}");
		expect(row.disposed).toEqual(disposed);
		expect(row.hub.number).not.toBeNull();
		expect(row.hub.keys).toEqual(disposed);
	});

	it("names an issue whose timeline read failed as unread, with the reason, and reads the rest (#6138)", async () => {
		const r = await run(["--dry-run"], {
			routes: {
				"repos/o/a/issues/6/timeline?per_page=100":
					buildRefusedAnswer("HTTP 502"),
			},
		});
		expect(r.status).toBe(0);
		expect(r.stderr.match(/o\/a#\d+: timeline unread/g)).toEqual([
			"o/a#6: timeline unread",
		]);
		const unread = r.stdout.split("\n").filter((l) => l.startsWith("unread"));
		expect(unread).toHaveLength(1);
		expect(unread[0]).toMatch(
			/^unread {2}o\/a#6 timeline unread \(.*HTTP 502.*\)$/,
		);
		expect(r.stdout).toMatch(/^C5 {2}o\/a#6 NO-TAKES/m);
		expect(r.stdout).toMatch(/^C1 {2}o\/a#4 gate NO-OUTPUT/m);
	});
});
