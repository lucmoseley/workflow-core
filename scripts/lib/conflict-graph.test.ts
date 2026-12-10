// @vitest-environment node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionsListed } from "./agent-liveness.js";
import { claimIssue } from "./arbiter-store.js";
import { buildLockRecord } from "./arbiter-testkit.ts";
import type { Candidate, HeldFile } from "./conflict-graph.js";
import { buildGraph, readHeldFiles, writeSetsFor } from "./conflict-graph.js";

const buildCand = (
	number: number,
	writeSet: string[],
	sizeBand: string | null = null,
): Candidate => ({
	number,
	writeSet,
	source: "band-read",
	sizeBand,
	unrevalidated: false,
});

const noQueue = { ok: true as const, files: [] };

const build = (candidates: Candidate[], files: HeldFile[] = []) =>
	buildGraph({
		candidates,
		held: { files, kept: false, why: null, queueWhy: null },
	});

const buildListed = ({
	ids,
	names = new Map(),
	terminal = new Set(),
}: {
	ids: Set<string>;
	names?: Map<string, string>;
	terminal?: Set<string>;
}): SessionsListed => ({
	ids,
	names,
	finished: new Set(),
	terminal,
	pids: new Map(),
	cwds: new Map(),
});

describe("which candidates cannot run alongside which", () => {
	it("names the pair and the file they share", () => {
		const g = build([
			buildCand(1, ["scripts/a.js"]),
			buildCand(2, ["scripts/a.js", "scripts/b.js"]),
		]);
		expect(g.conflicts).toEqual([{ a: 1, b: 2, paths: ["scripts/a.js"] }]);
	});

	it("leaves a pair sharing no file out of the graph", () => {
		const g = build([
			buildCand(1, ["scripts/a.js"]),
			buildCand(2, ["scripts/b.js"]),
		]);
		expect(g.conflicts).toEqual([]);
		expect(g.proposed).toEqual([1, 2]);
	});

	it("reports a doc-map-only overlap as stamp-sharing, not as a conflict", () => {
		const g = build([
			buildCand(1, ["docs/doc-map.md"]),
			buildCand(2, ["docs/doc-map.md"]),
		]);
		expect(g.conflicts).toEqual([]);
		expect(g.stampSharing.pairs).toBe(1);
		expect(g.proposed).toEqual([1, 2]);
	});

	it("reports a CLAUDE.md-only overlap as stamp-sharing, not as a conflict", () => {
		const g = build([buildCand(1, ["CLAUDE.md"]), buildCand(2, ["CLAUDE.md"])]);
		expect(g.conflicts).toEqual([]);
		expect(g.stampSharing.pairs).toBe(1);
		expect(g.proposed).toEqual([1, 2]);
	});

	it("still conflicts where a pair shares the stamp AND a real file", () => {
		const g = build([
			buildCand(1, ["docs/doc-map.md", "scripts/a.js"]),
			buildCand(2, ["docs/doc-map.md", "scripts/a.js"]),
		]);
		expect(g.conflicts).toEqual([{ a: 1, b: 2, paths: ["scripts/a.js"] }]);
		expect(g.stampSharing.pairs).toBe(0);
		expect(g.proposed).toEqual([1]);
	});
});

describe("what a running session rules out", () => {
	const buildHolder = (p: string, session = "Implement 900") => ({
		path: p,
		sessionId: "sess-1",
		session,
	});

	it("names the candidate, the file and the session holding it", () => {
		const g = build(
			[buildCand(7, ["scripts/a.js"])],
			[buildHolder("scripts/a.js")],
		);
		expect(g.inFlight).toEqual([
			{
				candidate: 7,
				paths: ["scripts/a.js"],
				session: "Implement 900",
				sessionId: "sess-1",
			},
		]);
		expect(g.proposed).toEqual([]);
		expect(g.dropped).toEqual([
			{
				number: 7,
				why: "Implement 900 holds scripts/a.js",
				kind: "held",
				heldBy: "Implement 900",
				sessionId: "sess-1",
				paths: ["scripts/a.js"],
			},
		]);
	});

	it("treats a held stamp as a queue, not a rule-out", () => {
		const g = build(
			[buildCand(7, ["docs/doc-map.md"])],
			[buildHolder("docs/doc-map.md")],
		);
		expect(g.inFlight).toEqual([]);
		expect(
			g.stampQueued.map((r: { candidate: number }) => r.candidate),
		).toEqual([7]);
		expect(g.proposed).toEqual([7]);
	});

	it("rules out another ticket on a queue ref's file, but not the ticket the ref carries (#7301)", () => {
		const ref = {
			path: "scripts/a.js",
			sessionId: null,
			session: "queue/implement-7-abc123 (#7)",
			tickets: [7],
		};
		const g = build(
			[buildCand(7, ["scripts/a.js"]), buildCand(8, ["scripts/a.js"])],
			[ref],
		);
		expect(g.inFlight).toEqual([
			{
				candidate: 8,
				paths: ["scripts/a.js"],
				session: "queue/implement-7-abc123 (#7)",
				sessionId: null,
			},
		]);
		expect(g.proposed).toEqual([7]);
	});

	it("ignores a file no candidate names", () => {
		const g = build(
			[buildCand(7, ["scripts/a.js"])],
			[buildHolder("app/page.tsx")],
		);
		expect(g.inFlight).toEqual([]);
		expect(g.proposed).toEqual([7]);
	});
});

describe("the proposed disjoint set", () => {
	it("keeps the higher-ranked of two candidates sharing a file", () => {
		const g = build([
			buildCand(1, ["scripts/a.js"]),
			buildCand(2, ["scripts/a.js"]),
			buildCand(3, ["scripts/c.js"]),
		]);
		expect(g.proposed).toEqual([1, 3]);
		expect(g.dropped).toEqual([
			{
				number: 2,
				why: "#1 already in the set names scripts/a.js",
				kind: "clash",
				with: 1,
				paths: ["scripts/a.js"],
			},
		]);
	});

	it("walks the ranking order it is handed, not the issue numbers", () => {
		const g = build([
			buildCand(9, ["scripts/a.js"]),
			buildCand(2, ["scripts/a.js"]),
		]);
		expect(g.proposed).toEqual([9]);
	});

	it("does not let a dropped candidate reserve the paths it never gets to write", () => {
		const g = build([
			buildCand(1, ["a.js"]),
			buildCand(2, ["a.js", "b.js"]),
			buildCand(3, ["b.js"]),
		]);
		expect(g.proposed).toEqual([1, 3]);
	});

	it("puts every candidate in exactly one of proposed and dropped", () => {
		const g = build([
			buildCand(1, ["a.js"]),
			buildCand(2, ["a.js"]),
			buildCand(3, ["docs/doc-map.md"]),
		]);
		expect(
			[
				...g.proposed,
				...g.dropped.map((d: { number: number }) => d.number),
			].sort((a, b) => a - b),
		).toEqual([1, 2, 3]);
	});

	it("admits a candidate nothing was predicted for, and says so", () => {
		const g = build([buildCand(1, ["scripts/a.js"]), buildCand(2, [])]);
		expect(g.proposed).toEqual([1, 2]);
		expect(g.noWriteSet).toEqual([2]);
	});

	it("admits every candidate where only the stamp is shared repo-wide", () => {
		const g = build([
			buildCand(1, ["docs/doc-map.md", "scripts/a.js"]),
			buildCand(2, ["docs/doc-map.md", "scripts/b.js"]),
			buildCand(3, ["docs/doc-map.md"]),
		]);
		expect(g.proposed).toEqual([1, 2, 3]);
		expect(g.dropped).toEqual([]);
	});
});

describe("the shape a capped pair list hides", () => {
	it("counts the pairs each file makes, hottest first", () => {
		const g = build([
			buildCand(1, ["hot.md", "cool.md"]),
			buildCand(2, ["hot.md", "cool.md"]),
			buildCand(3, ["hot.md"]),
		]);
		expect(g.conflictsByFile).toEqual([
			{ path: "hot.md", pairs: 3 },
			{ path: "cool.md", pairs: 1 },
		]);
	});
});

describe("the merge test's mechanical limbs", () => {
	it("pairs two small issues on one file, stamp included", () => {
		const g = build([
			buildCand(1, ["docs/doc-map.md"], "small"),
			buildCand(2, ["docs/doc-map.md"], "small"),
		]);
		expect(g.mergeable).toEqual([{ a: 1, b: 2, paths: ["docs/doc-map.md"] }]);
	});

	it("cannot admit a grep-derived candidate, which never carries a size (mantahostels#1001)", () => {
		const g = build([
			{
				number: 1,
				writeSet: ["scripts/a.js"],
				source: "grep",
				sizeBand: null,
				unrevalidated: false,
			},
			buildCand(2, ["scripts/a.js"], "small"),
		]);
		expect(g.mergeable).toEqual([]);
	});

	it("drops the pair where either side is not sized small", () => {
		const g = build([
			buildCand(1, ["scripts/a.js"], "small"),
			buildCand(2, ["scripts/a.js"], "medium"),
			buildCand(3, ["scripts/a.js"], null),
		]);
		expect(g.mergeable).toEqual([]);
	});
});

describe("what the graph says about its own inputs", () => {
	it("carries each candidate's source and size through to the graph", () => {
		const g = buildGraph({
			candidates: writeSetsFor(
				[
					{ number: 1, paths: ["body.md"] },
					{ number: 2, paths: [] },
				],
				[
					{
						number: 2,
						writeSet: ["a.js"],
						sizeBand: "small",
						unrevalidated: true,
					},
				],
			),
			held: { files: [], kept: false, why: null, queueWhy: null },
		});
		expect(g.candidates).toEqual([
			{
				number: 1,
				writeSet: ["body.md"],
				source: "body",
				sizeBand: null,
				unrevalidated: false,
			},
			{
				number: 2,
				writeSet: ["a.js"],
				source: "band-read",
				sizeBand: "small",
				unrevalidated: true,
			},
		]);
	});

	it("names a prediction's source `grep`, never a band read (mantahostels#588)", () => {
		const [c] = writeSetsFor(
			[{ number: 1, paths: [] }],
			[
				{
					number: 1,
					writeSet: ["scripts/a.js"],
					sizeBand: null,
					provisional: true,
				},
			],
		);
		expect(c).toMatchObject({ source: "grep", sizeBand: null });
	});

	it("reads a size a band read spelled `Small`, which nothing validates", () => {
		const g = build([
			buildCand(1, ["a.js"], "Small "),
			buildCand(2, ["a.js"], "SMALL"),
		]);
		expect(g.mergeable).toEqual([{ a: 1, b: 2, paths: ["a.js"] }]);
	});
});

describe("write-sets: a band read's, or the body's as a floor", () => {
	it("prefers the cached write-set and carries its size", () => {
		const sets = writeSetsFor(
			[{ number: 1, paths: ["docs/mentioned.md"] }],
			[
				{
					number: 1,
					writeSet: ["scripts/real.js"],
					sizeBand: "small",
				},
			],
		);
		expect(sets).toEqual([
			{
				number: 1,
				writeSet: ["scripts/real.js"],
				source: "band-read",
				sizeBand: "small",
				unrevalidated: false,
			},
		]);
	});

	it("falls back to the paths the body named, with no size", () => {
		const sets = writeSetsFor([{ number: 1, paths: ["b.md", "a.md"] }], []);
		expect(sets).toEqual([
			{
				number: 1,
				writeSet: ["a.md", "b.md"],
				source: "body",
				sizeBand: null,
				unrevalidated: false,
			},
		]);
	});

	it("carries a warm entry's unrevalidated flag through", () => {
		const sets = writeSetsFor(
			[{ number: 1, paths: [] }],
			[{ number: 1, writeSet: ["a.js"], unrevalidated: true }],
		);
		expect(sets[0].unrevalidated).toBe(true);
	});
});

describe("reading the live file claims", () => {
	let dir: string;
	let repo: string;
	const lock = (rel: string, sessionId: string) => {
		const key = crypto
			.createHash("sha256")
			.update(rel)
			.digest("hex")
			.slice(0, 16);
		const locks = path.join(
			dir,
			"projects",
			repo.replace(/[^a-zA-Z0-9]/g, "-"),
			"locks",
		);
		fs.mkdirSync(locks, { recursive: true });
		fs.writeFileSync(
			path.join(locks, `${key}.json`),
			JSON.stringify(buildLockRecord({ path: rel, sessionId })),
		);
	};

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "conflict-graph-"));
		repo = path.join(dir, "repo");
		vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
		vi.stubEnv("CLAUDE_PROJECT_DIR", repo);
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("keeps a claim whose session the oracle lists, and drops one it does not", () => {
		lock("scripts/live.js", "alive");
		lock("scripts/dead.js", "finished");
		const held = readHeldFiles(
			buildListed({
				ids: new Set(["alive"]),
				names: new Map([["alive", "Implement 900"]]),
			}),
			null,
			noQueue,
		);
		expect(held.files).toEqual([
			{ path: "scripts/live.js", sessionId: "alive", session: "Implement 900" },
		]);
		expect(held.kept).toBe(false);
	});

	it("adds each unlanded queue ref's files after the claims, and says when the refs could not be read (#7301)", () => {
		lock("scripts/live.js", "alive");
		const listed = buildListed({ ids: new Set(["alive"]) });
		const ref = {
			path: "scripts/b.js",
			sessionId: null,
			session: "queue/implement-9-abc123 (#9)",
			tickets: [9],
		};
		const held = readHeldFiles(listed, null, { ok: true, files: [ref] });
		expect(held.files.map((f: { path: string }) => f.path)).toEqual([
			"scripts/live.js",
			"scripts/b.js",
		]);
		expect(held.why).toBe(null);
		const unread = readHeldFiles(listed, null, { ok: false, why: "no remote" });
		expect(unread.files.map((f: { path: string }) => f.path)).toEqual([
			"scripts/live.js",
		]);
		const g = buildGraph({ candidates: [], held: unread });
		expect(g.heldDegraded).toBe(null);
		expect(g.queueDegraded).toBe(
			"the queue refs could not be read (no remote), so a file an unlanded queue ref changes was not checked",
		);
	});

	it("drops a claim whose listed holder is terminal, and keeps a working one's (#637)", () => {
		lock("scripts/live.js", "alive");
		lock("scripts/stopped.js", "stopped");
		const held = readHeldFiles(
			buildListed({
				ids: new Set(["alive", "stopped"]),
				terminal: new Set(["stopped"]),
			}),
			null,
			noQueue,
		);
		expect(held.files.map((f: { path: string }) => f.path)).toEqual([
			"scripts/live.js",
		]);
	});

	it("keeps every claim where liveness could not be read, and says why", () => {
		lock("scripts/live.js", "alive");
		lock("scripts/dead.js", "finished");
		const held = readHeldFiles({ why: "no daemon" }, null, noQueue);
		expect(held.files.map((f: { path: string }) => f.path).sort()).toEqual([
			"scripts/dead.js",
			"scripts/live.js",
		]);
		expect(held.kept).toBe(true);
		expect(held.why).toBe("no daemon");
		expect(buildGraph({ candidates: [], held }).heldDegraded).toEqual({
			why: "no daemon",
			kept: true,
		});
	});

	it("names a session the oracle did not name by a short id", () => {
		lock("scripts/live.js", "abcdef0123456789");
		const held = readHeldFiles(
			buildListed({ ids: new Set(["abcdef0123456789"]) }),
			null,
			noQueue,
		);
		expect(held.files[0].session).toBe("abcdef01");
	});

	it("reports an unreadable store rather than an empty frontier of claims", () => {
		const state = path.join(
			dir,
			"projects",
			repo.replace(/[^a-zA-Z0-9]/g, "-"),
		);
		fs.mkdirSync(state, { recursive: true });
		fs.writeFileSync(path.join(state, "locks"), "not a directory");
		const held = readHeldFiles(
			buildListed({ ids: new Set(["alive"]) }),
			null,
			noQueue,
		);
		expect(held.files).toEqual([]);
		expect(held.why).toMatch(/could not be read/);
	});

	it("does not count this run's own claims as a hold", () => {
		lock("scripts/mine.js", "me");
		lock("scripts/theirs.js", "other");
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", "me");
		const held = readHeldFiles(
			buildListed({ ids: new Set(["me", "other"]) }),
			null,
			noQueue,
		);
		expect(held.files.map((f: { path: string }) => f.path)).toEqual([
			"scripts/theirs.js",
		]);
	});

	it("is empty and uncomplaining where nothing has ever been claimed", () => {
		const held = readHeldFiles(
			buildListed({ ids: new Set(["alive"]) }),
			null,
			noQueue,
		);
		expect(held.files).toEqual([]);
		expect(held.why).toBe(null);
	});

	describe("a claim outliving its holder's issue (mantahostels#2764)", () => {
		it("drops a claim whose holder's issue closed, though the agents oracle still lists the finished session", () => {
			lock("scripts/guard-registry-atomicity.sh", "finished");
			claimIssue(2734, { sessionId: "finished" });
			const held = readHeldFiles(
				buildListed({
					ids: new Set(["finished"]),
					names: new Map([["finished", "Implement 2734"]]),
				}),
				new Set([1, 2, 3]),
				noQueue,
			);
			expect(held.files).toEqual([]);
		});

		it("keeps a claim whose holder's issue is still open", () => {
			lock("scripts/live.js", "alive");
			claimIssue(42, { sessionId: "alive" });
			const held = readHeldFiles(
				buildListed({ ids: new Set(["alive"]) }),
				new Set([42]),
				noQueue,
			);
			expect(held.files.map((f: { path: string }) => f.path)).toEqual([
				"scripts/live.js",
			]);
		});

		it("still drops a claim whose session the oracle does not list, issue open or not", () => {
			lock("scripts/bg-run.sh", "gone");
			claimIssue(2694, { sessionId: "gone" });
			const held = readHeldFiles(
				buildListed({ ids: new Set() }),
				new Set([2694]),
				noQueue,
			);
			expect(held.files).toEqual([]);
		});

		it("skips the issue check where no open-issue set is passed, unchanged from before mantahostels#2764", () => {
			lock("scripts/guard-registry-atomicity.sh", "finished");
			claimIssue(2734, { sessionId: "finished" });
			const held = readHeldFiles(
				buildListed({
					ids: new Set(["finished"]),
				}),
				null,
				noQueue,
			);
			expect(held.files.map((f: { path: string }) => f.path)).toEqual([
				"scripts/guard-registry-atomicity.sh",
			]);
		});

		it("keeps a claim where its holder has a stale record on a closed issue AND a live one still open — first-writer-wins over the two must not strand it", () => {
			lock("scripts/live.js", "busy");
			claimIssue(100, { sessionId: "busy" });
			claimIssue(200, { sessionId: "busy" });
			const held = readHeldFiles(
				buildListed({ ids: new Set(["busy"]) }),
				new Set([200]),
				noQueue,
			);
			expect(held.files.map((f: { path: string }) => f.path)).toEqual([
				"scripts/live.js",
			]);
		});

		it("drops a claim only where every issue its holder has ever claimed has closed", () => {
			lock("scripts/dead.js", "done");
			claimIssue(100, { sessionId: "done" });
			claimIssue(101, { sessionId: "done" });
			const held = readHeldFiles(
				buildListed({ ids: new Set(["done"]) }),
				new Set([200]),
				noQueue,
			);
			expect(held.files).toEqual([]);
		});

		it("reports why where the issue-claims store itself could not be read, rather than skipping silently", () => {
			lock("scripts/live.js", "alive");
			const issueClaimsDir = path.join(
				dir,
				"projects",
				repo.replace(/[^a-zA-Z0-9]/g, "-"),
				"issue-claims",
			);
			fs.mkdirSync(path.dirname(issueClaimsDir), { recursive: true });
			fs.writeFileSync(issueClaimsDir, "not a directory");
			const held = readHeldFiles(
				buildListed({ ids: new Set(["alive"]) }),
				new Set([1]),
				noQueue,
			);
			expect(held.files.map((f: { path: string }) => f.path)).toEqual([
				"scripts/live.js",
			]);
			expect(held.why).toMatch(/issue-claims store could not be read/);
			expect(held.kept).toBe(true);
		});
	});
});

describe("the stamp-sharing summary names what was shared", () => {
	it("names the stamp the pairs actually share, not the whole allowlist", () => {
		const g = buildGraph({
			candidates: [
				buildCand(1, ["docs/doc-map.md"]),
				buildCand(2, ["docs/doc-map.md"]),
			],
			held: { files: [], kept: false, why: null, queueWhy: null },
			stamps: ["docs/doc-map.md", "docs/never-touched.md"],
		});
		expect(g.stampSharing.paths).toEqual(["docs/doc-map.md"]);
	});
});

describe("which issues the band read is nominated to cover (mantahostels#1484)", () => {
	const buildProv = (number: number, writeSet: string[]): Candidate => ({
		number,
		writeSet,
		source: "grep",
		sizeBand: null,
		unrevalidated: false,
	});

	it("nominates both sides of a provisional pair sharing a real file", () => {
		const g = build([
			buildProv(1, ["scripts/a.js"]),
			buildProv(2, ["scripts/a.js"]),
		]);
		expect(g.nominated).toEqual([
			{ number: 1, paths: ["scripts/a.js"], with: [2] },
			{ number: 2, paths: ["scripts/a.js"], with: [1] },
		]);
	});

	it("nominates nobody for a stamp-only overlap, which merges anyway", () => {
		const g = build([
			buildProv(1, ["docs/doc-map.md", "CLAUDE.md"]),
			buildProv(2, ["docs/doc-map.md", "CLAUDE.md"]),
		]);
		expect(g.nominated).toEqual([]);
		expect(g.stampSharing.pairs).toBe(1);
	});

	it("nominates the sizeless side of a warm/provisional pair, not the warm one", () => {
		const g = build([
			buildCand(1, ["scripts/a.js"], "small"),
			buildProv(2, ["scripts/a.js"]),
		]);
		expect(g.nominated).toEqual([
			{ number: 2, paths: ["scripts/a.js"], with: [1] },
		]);
	});

	it("leaves a provisional candidate sharing no file with anything alone", () => {
		const g = build([
			buildProv(1, ["scripts/a.js"]),
			buildProv(2, ["scripts/b.js"]),
		]);
		expect(g.nominated).toEqual([]);
	});

	it("nominates a body-sourced row too, which carries no size either", () => {
		const g = buildGraph({
			candidates: writeSetsFor(
				[
					{ number: 1, paths: ["scripts/a.js"] },
					{ number: 2, paths: ["scripts/a.js"] },
				],
				[{ number: 2, writeSet: ["scripts/a.js"], sizeBand: "small" }],
			),
			held: { files: [], kept: false, why: null, queueWhy: null },
		});
		expect(g.nominated).toEqual([
			{ number: 1, paths: ["scripts/a.js"], with: [2] },
		]);
	});

	it("nominates on the substrate half of an overlap that is part stamp", () => {
		const g = build([
			buildProv(1, ["docs/doc-map.md", "scripts/a.js"]),
			buildProv(2, ["docs/doc-map.md", "scripts/a.js"]),
		]);
		expect(g.nominated[0].paths).toEqual(["scripts/a.js"]);
	});

	it("gathers every partner and path a candidate is nominated by", () => {
		const g = build([
			buildProv(1, ["scripts/a.js", "scripts/b.js"]),
			buildProv(2, ["scripts/a.js"]),
			buildProv(3, ["scripts/b.js"]),
		]);
		expect(g.nominated[0]).toEqual({
			number: 1,
			paths: ["scripts/a.js", "scripts/b.js"],
			with: [2, 3],
		});
	});

	it("walks the ranking order it is handed, not the issue numbers", () => {
		const g = build([
			buildProv(9, ["scripts/a.js"]),
			buildProv(4, ["scripts/a.js"]),
		]);
		expect(g.nominated.map((n: { number: number }) => n.number)).toEqual([
			9, 4,
		]);
	});
});
