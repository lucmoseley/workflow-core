// @vitest-environment node
// #5872

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPrintedAnswer } from "./lib/gh-stub.ts";
import {
	ago,
	at,
	NOW,
	record,
	run,
	setUpStaleRun,
} from "./lib/stale-ticket-run-testkit.ts";

setUpStaleRun();

describe("stale-ticket-run", () => {
	describe("a cause ticket across runs (#5998)", () => {
		const causeTitle = "Stale-ticket cause: C5 NO-TAKES";
		const causeKeys = ["o/a#4:C5", "o/a#6:C5"];
		const twoNoTakes = {
			"check-issue-labels.js": {
				findings: [4, 6].map((number) => ({
					severity: "FAIL",
					tag: "NO-TAKES",
					message: "no takes: label",
					number,
				})),
			},
		};
		const newestRow = () =>
			JSON.parse(
				fs.readFileSync(record(), "utf8").trim().split("\n").at(-1) ?? "{}",
			);

		it("files a cause on two issues and records its ticket and keys", async () => {
			const r = await run([], { envelopes: twoNoTakes });
			expect(r.status).toBe(0);
			expect(r.log).toContain(causeTitle);
			expect(newestRow().causes).toEqual({
				"C5 NO-TAKES": { number: 77, keys: causeKeys },
			});
		});

		it("files nothing for the same keys once the ticket has closed", async () => {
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
					hub: { number: null, keys: [] },
					disposed: [],
					causes: { "C5 NO-TAKES": { number: 50, keys: causeKeys } },
					gates: {},
				})}\n`,
			);
			const r = await run([], {
				envelopes: twoNoTakes,
				routes: {
					"issue view 50 --repo o/core --json state": buildPrintedAnswer(
						JSON.stringify({ state: "CLOSED" }),
					),
				},
			});
			expect(r.status).toBe(0);
			expect(r.log).not.toContain(causeTitle);
			const row = newestRow();
			expect(row.causes).toEqual({});
			expect(row.causesDisposed).toEqual({ "C5 NO-TAKES": causeKeys });
		});
	});

	describe("a count gate's reading history", () => {
		const Counted = {
			"check-gates.js": {
				rows: [
					{
						number: 4,
						state: "READING",
						reading: "3 of 50",
						command: "true",
						closed: false,
					},
				],
			},
		};

		it("lists a count gate unmoved in the history as one C1-or-C7 stall line (#6900)", async () => {
			const history = at("refill", ".gate-history.jsonl");
			fs.mkdirSync(path.dirname(history), { recursive: true });
			const since = Date.parse(ago(9));
			fs.writeFileSync(
				history,
				`${JSON.stringify({ repo: "o/a", issue: 4, command: "true", at: since, counts: [{ a: 3, b: 50, since }] })}\n`,
			);
			const r = await run(["--dry-run"], { envelopes: Counted, history });
			expect(r.status).toBe(0);
			expect(r.stdout).toMatch(
				/^C1 {2}o\/a#4 gate READING: 3 of 50; unmoved 9 d; C1 wrong measure or C7 data not accruing, the session decides/m,
			);
			expect(r.stdout).not.toMatch(/^C7 {2}o\/a#4/m);
		});

		it("warns when the history cannot be read, and still completes", async () => {
			const history = at("refill", "unreadable");
			fs.mkdirSync(history, { recursive: true });
			const r = await run(["--dry-run"], { envelopes: Counted, history });
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("o/a#4: gate history unread");
			expect(r.stdout).toMatch(/^o\/a: /m);
		});
	});
});
