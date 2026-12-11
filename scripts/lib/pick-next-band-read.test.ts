// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	bandReadRequiredOf,
	dumpBodies,
	prewarm,
} from "./pick-next-band-read.js";
import type { TrackedFiles } from "./pick-next-collisions.js";
import { bodyHash, cacheDir, readEntry } from "./write-set-cache.js";
import { predictKey, storeProvisional } from "./write-set-predict.js";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "pick-next-band-read-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const tracked: TrackedFiles = { ok: true, files: ["scripts/a.js"] };
const buildIssue = (number: number, body: string, labels: string[] = []) => ({
	number,
	title: `issue ${number}`,
	body,
	labels,
});
const buildHeld = (
	number: number,
	body: string,
	fields: { writeSet?: string[]; predictKey: string },
) => ({
	number,
	issue: number,
	bodyHash: bodyHash(body),
	derivedAt: "2026-12-01T00:00:00.000Z",
	writeSet: fields.writeSet ?? [],
	trackedAtDerive: [],
	gist: null,
	provisional: true as const,
	predictedSize: null,
	predictKey: fields.predictKey,
	unrevalidated: false,
});
const buildMiss = (number: number, body: string) => ({
	number,
	state: "cold",
	bodyHash: bodyHash(body),
	gonePaths: null,
});

describe("the prediction stored over each miss (mantahostels#1001)", () => {
	it("leaves nothing to derive on a first run, so no band read is dispatched", () => {
		const frontier = [buildIssue(1, "one"), buildIssue(2, "two")];
		const r = prewarm(dir, frontier, {
			tracked,
			split: { warm: [], cold: [buildMiss(1, "one"), buildMiss(2, "two")] },
			enabled: true,
		});
		expect(r.warm).toEqual([]);
		expect(r.cold).toEqual([]);
		expect(r.provisional.map((p) => [p.number, p.replaced])).toEqual([
			[1, "cold"],
			[2, "cold"],
		]);
	});

	it("reads its own prediction back as provisional on the next run, never as warm", () => {
		const carried = buildHeld(1, "one", {
			predictKey: predictKey(buildIssue(1, "one")),
		});
		const r = prewarm(dir, [buildIssue(1, "one")], {
			tracked,
			split: { warm: [carried], cold: [] },
			enabled: true,
		});
		expect(r.warm).toEqual([]);
		expect(r.provisional).toEqual([carried]);
	});

	it("leaves a wayfinder:map issue cold, and says why", () => {
		const body = "`scripts/a.js`";
		const r = prewarm(dir, [buildIssue(1, body, ["wayfinder:map"])], {
			tracked,
			split: { warm: [], cold: [buildMiss(1, body)] },
			enabled: true,
		});
		expect(r.cold.map((c: { number: number }) => c.number)).toEqual([1]);
		expect(r.skipped).toEqual([
			{ number: 1, why: expect.stringMatching(/wayfinder:map/) },
		]);
	});
});

describe("a provisional entry derived under an older rule (#7501)", () => {
	const body = "edit `a.js`";
	const stale = buildHeld(1, body, {
		writeSet: ["scripts/old.js"],
		predictKey: "derived-before-the-rule-changed",
	});

	it("is re-derived under the current rule instead of served", () => {
		const r = prewarm(dir, [buildIssue(1, body)], {
			tracked,
			split: { warm: [stale], cold: [] },
			enabled: true,
		});
		expect(r.provisional.map((p) => [p.writeSet, p.replaced])).toEqual([
			[["scripts/a.js"], "predict-inputs-changed"],
		]);
		expect(readEntry(dir, 1)).toMatchObject({
			provisional: true,
			predictKey: predictKey(buildIssue(1, body)),
		});
	});

	it("is re-derived when only the title changed, since the rule reads it", () => {
		const issue = buildIssue(1, body);
		const r = prewarm(dir, [{ ...issue, title: "a new title" }], {
			tracked,
			split: {
				warm: [{ ...stale, predictKey: predictKey(issue) }],
				cold: [],
			},
			enabled: true,
		});
		expect(r.provisional[0]?.replaced).toBe("predict-inputs-changed");
	});

	it("keeps serving the stale entry where it cannot be re-derived, and says so", () => {
		const r = prewarm(dir, [buildIssue(1, body)], {
			tracked: { ok: false, error: "git ls-files failed" },
			split: { warm: [stale], cold: [] },
			enabled: true,
		});
		expect(r.provisional).toEqual([stale]);
		expect(r.skipped).toEqual([
			{ number: 1, why: expect.stringMatching(/stale prediction is kept/) },
		]);
	});

	it("leaves a band-read entry alone, whatever its key", () => {
		const { predictedSize: _size, predictKey: _key, ...rest } = stale;
		const banded = { ...rest, provisional: false as const, sizeBand: "S" };
		const r = prewarm(dir, [buildIssue(1, body)], {
			tracked,
			split: { warm: [banded], cold: [] },
			enabled: true,
		});
		expect(r.warm).toEqual([banded]);
		expect(readEntry(dir, 1)).toBeNull();
	});
});

describe("a provisional entry whose issue gained wayfinder:map after it was derived (#7732)", () => {
	const body = "edit `a.js`";
	const issue = buildIssue(1, body);

	it("is dropped from the store and left to derive, saying why", () => {
		storeProvisional(dir, issue, tracked);
		const held = buildHeld(1, body, {
			writeSet: ["scripts/a.js"],
			predictKey: predictKey(issue),
		});
		const r = prewarm(dir, [{ ...issue, labels: ["wayfinder:map"] }], {
			tracked,
			split: { warm: [held], cold: [] },
			enabled: true,
		});
		expect(r.provisional).toEqual([]);
		expect(r.cold).toEqual([buildMiss(1, body)]);
		expect(r.skipped).toEqual([
			{ number: 1, why: expect.stringMatching(/wayfinder:map/) },
		]);
		expect(readEntry(dir, 1)).toBeNull();
	});

	it("is served as before while the issue carries no such label", () => {
		storeProvisional(dir, issue, tracked);
		const held = buildHeld(1, body, {
			writeSet: ["scripts/a.js"],
			predictKey: predictKey(issue),
		});
		const r = prewarm(dir, [issue], {
			tracked,
			split: { warm: [held], cold: [] },
			enabled: true,
		});
		expect(r.provisional).toEqual([held]);
		expect(r.cold).toEqual([]);
		expect(readEntry(dir, 1)).not.toBeNull();
	});

	it("is not served on a run that skips the prewarm either, though the store is left alone", () => {
		storeProvisional(dir, issue, tracked);
		const held = buildHeld(1, body, { predictKey: predictKey(issue) });
		const r = prewarm(dir, [{ ...issue, labels: ["wayfinder:map"] }], {
			tracked,
			split: { warm: [held], cold: [] },
			enabled: false,
		});
		expect(r.provisional).toEqual([]);
		expect(r.cold).toEqual([buildMiss(1, body)]);
		expect(readEntry(dir, 1)).not.toBeNull();
	});

	it("says so where the stored prediction cannot be removed", () => {
		const file = path.join(cacheDir(dir), "1.json");
		fs.mkdirSync(path.join(file, "blocker"), { recursive: true });
		const held = buildHeld(1, body, { predictKey: predictKey(issue) });
		const r = prewarm(dir, [{ ...issue, labels: ["wayfinder:map"] }], {
			tracked,
			split: { warm: [held], cold: [] },
			enabled: true,
		});
		expect(r.provisional).toEqual([]);
		expect(r.skipped).toEqual([
			{ number: 1, why: expect.stringMatching(/could not be removed/) },
		]);
	});
});

describe("the bodies dumped for a band read (mantahostels#409)", () => {
	it("names the issue in the file, so a band read needs no second lookup", () => {
		const out = path.join(dir, "bodies");
		const r = dumpBodies(out, [{ number: 7, title: "a title", body: "text" }]);
		expect(r).toEqual({ ok: true, dir: out, count: 1 });
		const f = fs.readFileSync(path.join(out, "7.md"), "utf8");
		expect(f).toMatch(/#7 — a title/);
		expect(f).toContain("text");
	});

	it("writes the key into each dumped body, so a band read needs no lookup (mantahostels#385)", () => {
		const out = path.join(dir, "bodies");
		dumpBodies(out, [{ number: 1, title: "t", body: "one" }]);
		expect(fs.readFileSync(path.join(out, "1.md"), "utf8")).toContain(
			`<!-- body-hash: ${buildMiss(1, "one").bodyHash} -->`,
		);
	});
});

describe("whether the run needs a band read (mantahostels#1485)", () => {
	it("is true on a cold entry alone, even with nothing nominated", () => {
		expect(
			bandReadRequiredOf({ nominated: [] }, { cold: [buildMiss(1, "x")] }),
		).toBe(true);
	});

	it("is true where the nomination list is non-empty", () => {
		expect(bandReadRequiredOf({ nominated: [1] }, { cold: [] })).toBe(true);
	});

	it("stays false with nothing nominated and nothing cold", () => {
		expect(bandReadRequiredOf({ nominated: [] }, { cold: [] })).toBe(false);
	});
});
