// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	entryMapDoc,
	fixture,
	OVER,
	openIssue,
	prose,
	run,
} from "./lib/doc-map-budget-testkit.ts";

describe("the scheduled §B budget reporter", () => {
	it("carries §B's entry count and 7-day rate in the filed body (lucmoseley/mantahostels#1347)", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: entryMapDoc(12),
			historyCommits: [
				{ mapText: entryMapDoc(3), daysAgo: 10 },
				{ mapText: entryMapDoc(5), daysAgo: 7 },
				{ mapText: entryMapDoc(12), daysAgo: 0 },
			],
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();
		expect(filedBody).toContain("§B holds 12 entries");
		expect(filedBody).toMatch(
			/\+1\.0\/day over the last 7\.0 day\(s\) of git history/,
		);
	});

	it("reports the rate over the actual span when git history is under 7 days (lucmoseley/mantahostels#1347)", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: entryMapDoc(9),
			historyCommits: [
				{ mapText: entryMapDoc(2), daysAgo: 3 },
				{ mapText: entryMapDoc(9), daysAgo: 0 },
			],
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();
		expect(filedBody).toContain("§B holds 9 entries");
		expect(filedBody).toMatch(
			/\+2\.3\/day over the last 3\.0 day\(s\) of git history/,
		);
	});

	describe("the births-over-cap line", () => {
		const birthDoc = (entries: [string, number][]) =>
			[
				"# Doc map",
				"",
				"v1.0 · 22 August 2026",
				"",
				"## Section A — authority register",
				"",
				"| Path | Role | Authority |",
				"",
				"## Section B",
				"",
				prose(OVER),
				"",
				...entries.flatMap(([id, n]) => [
					`### ${id} · ${id}`,
					"",
					"- **Owner:** x",
					"",
					prose(n),
					"",
				]),
				"## Section C — question routes",
				"",
				"padding words that must not be counted",
				"",
			].join("\n");

		const filedBodyFor = (history: { mapText: string; daysAgo: number }[]) => {
			const fx = fixture({
				words: 0,
				ghIssueList: openIssue("takes:human"),
				existingBody: "stale body",
				mapText: history.at(-1)?.mapText,
				historyCommits: history,
			});
			expect(run(fx).code).toBe(0);
			return fx.issueBody.body();
		};

		it("names an entry born over the cap, with its birth word count", () => {
			const filedBody = filedBodyFor([
				{ mapText: birthDoc([["B1", 10]]), daysAgo: 3 },
				{
					mapText: birthDoc([
						["B1", 10],
						["B2", 400],
					]),
					daysAgo: 1,
				},
			]);
			expect(filedBody).toContain("2 entries born in the last 7 day(s)");
			expect(filedBody).toContain(
				"1 over the 300-word prose cap at birth, heaviest first: §B2 (400).",
			);
		});

		it("measures at birth, so a drained entry still counts", () => {
			const filedBody = filedBodyFor([
				{ mapText: birthDoc([["B1", 900]]), daysAgo: 3 },
				{ mapText: birthDoc([["B1", 20]]), daysAgo: 1 },
			]);
			expect(filedBody).toContain(
				"1 over the 300-word prose cap at birth, heaviest first: §B1 (900).",
			);
		});

		it("says none where every birth was under the cap", () => {
			const filedBody = filedBodyFor([
				{ mapText: birthDoc([["B1", 10]]), daysAgo: 3 },
				{
					mapText: birthDoc([
						["B1", 10],
						["B2", 20],
					]),
					daysAgo: 1,
				},
			]);
			expect(filedBody).toContain("none over the 300-word prose cap at birth.");
		});

		it("reports births as unavailable outside a git repo", () => {
			const fx = fixture({
				words: OVER,
				ghIssueList: openIssue("takes:human"),
				existingBody: "stale body",
			});
			expect(run(fx).code).toBe(0);
			expect(fx.issueBody.body()).toContain("Births over cap unavailable");
		});

		it("never gates — an all-over-cap week still exits 0", () => {
			const fx = fixture({
				words: 0,
				ghIssueList: openIssue("takes:human"),
				existingBody: "stale body",
				mapText: birthDoc([["B1", 900]]),
				historyCommits: [{ mapText: birthDoc([["B1", 900]]), daysAgo: 1 }],
			});
			expect(run(fx).code).toBe(0);
		});
	});

	it("reports the rate as unavailable outside a git repo", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();
		expect(filedBody).toContain(
			"rate unavailable (docs/doc-map.md's git history could not be read)",
		);
	});
});
