// @vitest-environment node
import { describe, expect, it } from "vitest";
import { here, readLog, store } from "./lib/pick-next-output-testkit.ts";
import {
	installPickNextHarness,
	kit,
	run,
	stubRepo,
} from "./lib/pick-next-testkit.ts";
import { present } from "./lib/present-testkit.ts";
import { readEntry } from "./lib/write-set-cache.js";

installPickNextHarness();

describe("the write-set cache", () => {
	describe("pre-warming a miss in the run that finds it (mantahostels#1001)", () => {
		it("prints a provisional row apart from a warm one, and says it has no size", async () => {
			store(1, "one");
			const r = await here({
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, title: "Do the thing", body: "two" },
				],
			});
			expect(r.out).toMatch(/warm {2}#1 {2}1 path\(s\), M — what it does/);
			expect(r.out).toMatch(
				/prov {2}#2 {2}0 path\(s\), no size \(predicted: small\) — Do the thing/,
			);
		});

		it("carries the two apart in --json, so a reader taking `warm` gets band reads only", async () => {
			store(1, "one");
			const r = await here(
				{
					issues: [
						{ number: 1, body: "one" },
						{ number: 2, title: "Do the thing", body: "two" },
					],
				},
				["--json"],
			);
			const j = r.json().writeSetCache;
			expect(j.warm.map((w: { number: number }) => w.number)).toEqual([1]);
			expect(j.provisional).toEqual([
				{
					number: 2,
					writeSet: [],
					sizeBand: null,
					predictedSize: "small",
					gist: "Do the thing",
					derivedAt: expect.any(String),
					provisional: true,
					replaced: "cold",
					unrevalidated: false,
				},
			]);
			expect(j.cold).toEqual([]);
			expect(j.prewarmed).toBe(true);
		});

		it("predicts the paths the body names, plus doc-map off a §B entry", async () => {
			stubRepo(["scripts/a.js", "docs/doc-map.md"]);
			const r = await here(
				{ issues: [{ number: 1, body: "edit `scripts/a.js`, register §B7" }] },
				["--json"],
			);
			expect(r.json().writeSetCache.provisional[0].writeSet).toEqual([
				"docs/doc-map.md",
				"scripts/a.js",
			]);
		});

		it("leaves a wayfinder:map issue cold, and says why", async () => {
			const r = await here(
				{
					issues: [
						{ number: 1, body: "`scripts/a.js`", labels: ["wayfinder:map"] },
					],
				},
				["--json"],
			);
			expect(r.json().writeSetCache.cold[0].number).toBe(1);
			expect(r.json().writeSetCache.prewarmSkipped).toEqual([
				{ number: 1, why: expect.stringMatching(/wayfinder:map/) },
			]);
			const text = await here({
				issues: [
					{ number: 1, body: "`scripts/a.js`", labels: ["wayfinder:map"] },
				],
			});
			expect(text.out).toMatch(/not predicted: #1 — wayfinder:map/);
		});

		it("records the provisional tickets apart from warm in the measurement log", async () => {
			store(1, "one");
			await here({
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
				],
			});
			expect(readLog()[0].warm).toBe(1);
			expect(readLog()[0].provisional).toBe(1);
			expect(readLog()[0].cold).toBe(0);
			expect(readLog()[0].provisionalNumbers).toEqual([2]);
		});

		it("changes neither the order nor the shortlist", async () => {
			const r = await here({
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
				],
			});
			expect(r.order()).toEqual([1, 2]);
			expect(r.out).toMatch(/TAKEABLE NOW: 2/);
		});

		it("stores nothing at all under --no-prewarm", async () => {
			const r = await here({ issues: [{ number: 1, body: "one" }] }, [
				"--json",
				"--no-prewarm",
			]);
			expect(r.json().writeSetCache.prewarmed).toBe(false);
			expect(readEntry(present(kit.repoRoot), 1)).toBeNull();
		});

		it("stores nothing against another repository, whose issue numbers are not ours", async () => {
			const r = await run({ issues: [{ number: 1, body: "one" }] }, ["--json"]);
			expect(r.json().writeSetCache.provisional).toEqual([]);
			expect(readEntry(present(kit.repoRoot), 1)).toBeNull();
		});
	});
});
