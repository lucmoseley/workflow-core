// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TrackedFiles } from "./pick-next-collisions.js";
import {
	annotatePaths,
	collisionBlockLines,
	collisionsOf,
} from "./pick-next-collisions.js";

const tracked: TrackedFiles = { ok: true, files: ["scripts/a.js"] };
const buildIssue = (number: number, assignees: string[] = []) => ({
	number,
	assignees,
	body: "`scripts/a.js`",
});

describe("frontier and in-flight pairs", () => {
	it("pairs a candidate only with an issue a live session is on", () => {
		const one = buildIssue(1);
		const two = buildIssue(2, ["luc"]);
		const claimed = collisionsOf(
			annotatePaths([one], tracked),
			[one, two],
			new Map([[2, "alice"]]),
			tracked,
		);
		expect(claimed.collisions).toEqual([]);
		expect(claimed.inFlightCollisions).toMatchObject([
			{ candidate: 1, inFlight: 2 },
		]);
		const open = collisionsOf(
			annotatePaths([one, two], tracked),
			[one, two],
			new Map(),
			tracked,
		);
		expect(open.inFlightCollisions).toEqual([]);
		expect(open.collisions).toEqual([{ a: 1, b: 2, paths: ["scripts/a.js"] }]);
	});

	it("carries the session alongside the assignee, not instead of it", () => {
		const one = buildIssue(1);
		const two = buildIssue(2, ["luc"]);
		const { inFlightCollisions } = collisionsOf(
			annotatePaths([one], tracked),
			[one, two],
			new Map([[2, "alice"]]),
			tracked,
		);
		expect(inFlightCollisions[0]).toEqual({
			candidate: 1,
			inFlight: 2,
			claimedBy: ["luc"],
			claimedSession: "alice",
			paths: ["scripts/a.js"],
		});
	});
});

describe("the POSSIBLE FILE COLLISIONS lines", () => {
	const buildPair = (a: number, b: number, paths: string[]) => ({
		a,
		b,
		paths,
	});
	const lines = (
		collisions: ReturnType<typeof buildPair>[],
		{ docMapQueue = [] as number[], inFlight = 0 } = {},
	) =>
		collisionBlockLines({
			tracked,
			collisions,
			inFlightCollisions: Array.from({ length: inFlight }, (_, k) => ({
				candidate: 1,
				inFlight: k + 2,
				claimedBy: ["luc"],
				claimedSession: "self",
				paths: ["scripts/a.js"],
			})),
			docMapQueue,
			claims: { kept: true },
			listed: { names: new Map() },
		}).join("\n");

	it("suppresses a pair sharing only docs/doc-map.md behind a summary count", () => {
		const out = lines([
			buildPair(1, 2, ["docs/doc-map.md"]),
			buildPair(1, 3, ["docs/doc-map.md"]),
			buildPair(2, 3, ["docs/doc-map.md"]),
		]);
		expect(out).not.toMatch(/possible collision:/);
		expect(out).toMatch(
			/3 pairs sharing only a stamp path \(docs\/doc-map\.md\) suppressed; --json carries every pair\./,
		);
		expect(out).not.toMatch(/DOC-MAP QUEUE/);
	});

	it("suppresses a pair sharing only CLAUDE.md, the other ruled stamp path (mantahostels#1301, mantahostels#1312)", () => {
		const out = lines([buildPair(1, 2, ["CLAUDE.md"])]);
		expect(out).not.toMatch(/possible collision:/);
		expect(out).toMatch(
			/1 pair sharing only a stamp path \(CLAUDE\.md\) suppressed;/,
		);
		expect(out).not.toMatch(/docs\/doc-map\.md/);
	});

	it("does not point a CLAUDE.md-only suppression at the DOC-MAP QUEUE (mantahostels#1312)", () => {
		const out = lines([buildPair(1, 2, ["CLAUDE.md"])], { docMapQueue: [3] });
		expect(out).toMatch(
			/1 pair sharing only a stamp path \(CLAUDE\.md\) suppressed; --json/,
		);
		expect(
			lines([buildPair(1, 2, ["docs/doc-map.md"])], { docMapQueue: [1] }),
		).toMatch(
			/\(docs\/doc-map\.md\) suppressed — see the DOC-MAP QUEUE below;/,
		);
	});

	it("still prints, in full, a pair sharing docs/doc-map.md plus a second path", () => {
		const out = lines([buildPair(1, 2, ["docs/doc-map.md", "scripts/a.js"])]);
		expect(out).toMatch(
			/possible collision: #1 <-> #2 on docs\/doc-map\.md, scripts\/a\.js/,
		);
		expect(out).not.toMatch(/suppressed/);
	});

	it("caps the printed in-flight pairs and says how many it withheld", () => {
		const out = lines([], { inFlight: 156 });
		expect(out.match(/in flight:/g)).toHaveLength(20);
		expect(out).toMatch(
			/\.\.\. and 136 more in-flight pairs — --json carries every one\./,
		);
		expect(lines([], { inFlight: 20 })).not.toMatch(/more in-flight pairs/);
	});

	it("prints nothing where no pair fired, and says the block is unavailable where git listed no files", () => {
		expect(lines([])).toBe("");
		expect(
			collisionBlockLines({
				tracked: { ok: false, error: "git ls-files failed" },
				collisions: [],
				inFlightCollisions: [],
				docMapQueue: [],
				claims: {},
				listed: {},
			}),
		).toEqual([
			"\nPOSSIBLE FILE COLLISIONS — unavailable: could not list tracked files\n  git ls-files failed",
		]);
	});
});
