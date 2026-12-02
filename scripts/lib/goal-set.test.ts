// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Graph } from "./blocker-graph.js";
import { writeAdopterCheckout } from "./claim-store-testkit.ts";
import { goalRefRepo } from "./goal-ref-repo.js";
import type { ResolvedGoal } from "./goal-set.js";
import { resolveGoal } from "./goal-set.js";
import type { AskedRef } from "./refill-goal.js";

const OWN = "o/r";
const buildIssue = (number: number, parent: number | string | null = null) => ({
	number,
	parent:
		typeof parent === "number"
			? `https://api.github.com/repos/${OWN}/issues/${parent}`
			: parent,
});
const numbers = (issues: { number: number }[]) => issues.map((i) => i.number);
const buildGraph = (ownRepo: string): Graph => ({
	nodes: new Map(),
	holds: new Map(),
	parentOf: new Map(),
	openChildren: new Map(),
	childrenUnread: new Map(),
	ownRepo,
});
const membersOf = (goal: ResolvedGoal | null) => {
	if (!goal || !("members" in goal))
		throw new Error(`no members resolved: ${JSON.stringify(goal)}`);
	return goal.members;
};

describe("a drain goal's members (#3866)", () => {
	const map = [
		buildIssue(1),
		buildIssue(2, 1),
		buildIssue(3, 2),
		buildIssue(4),
		buildIssue(5, 4),
	];
	const drained = (
		issues: { number: number; parent: string | null }[],
		ref: { repo: string; number: number },
	) =>
		numbers(
			membersOf(
				resolveGoal(
					{ form: "drain", ref },
					issues.map((i) => ({ ...i, title: `t${i.number}` })),
					buildGraph(OWN),
					(asked: AskedRef) => asked.repo,
				),
			),
		);

	it("drains a ref's open descendants at any depth, not the ref or a stranger", () => {
		expect(drained(map, { repo: OWN, number: 1 })).toEqual([2, 3]);
	});

	it("takes a child filed since under a descendant, the goal unchanged", () => {
		const later = [...map, buildIssue(6, 2)];
		expect(drained(later, { repo: OWN, number: 1 })).toEqual([2, 3, 6]);
	});

	it("drains a child whose parent is another repo's issue, and not one in a third repo sharing its number", () => {
		const issues = [
			buildIssue(7, "https://api.github.com/repos/o/manta/issues/40"),
			buildIssue(8, 7),
			buildIssue(9, "https://api.github.com/repos/o/z/issues/40"),
		];
		expect(drained(issues, { repo: "o/manta", number: 40 })).toEqual([7, 8]);
	});
});

describe("resolveGoal (#4382)", () => {
	const map = [
		buildIssue(1),
		buildIssue(2, 1),
		buildIssue(3, 2),
		buildIssue(5),
	].map((i) => ({
		...i,
		title: `t${i.number}`,
	}));
	const graph = buildGraph(OWN);
	let home = "";
	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "goal-set-"));
		writeAdopterCheckout(path.join(home, "manta"), "o/manta");
		vi.stubEnv("HOME", home);
	});
	afterEach(() => {
		fs.rmSync(home, { recursive: true, force: true });
	});
	const ownCheckout = (ref: AskedRef, own: string | null) =>
		goalRefRepo(ref, own, path.join(home, "r"));

	it("ranks nothing for a checkout gone from the machine, and says so", () => {
		expect(
			resolveGoal(
				{ form: "drain", ref: { repo: "ghost", number: 5 } },
				map,
				graph,
				ownCheckout,
			),
		).toEqual({
			members: [],
			ranked: [],
			notice: "--goal names ghost#5: no checkout named ghost",
		});
		for (const repo of [null, "r"])
			expect(
				resolveGoal(
					{ form: "drain", ref: { repo, number: 1 } },
					map,
					graph,
					ownCheckout,
				),
			).toMatchObject({ ranked: [2, 3], notice: null });
	});

	it("refuses an unblock in another repo, naming it, and ranks an issue list here", () => {
		expect(
			resolveGoal(
				{ form: "unblock", ref: { repo: "manta", number: 40 } },
				map,
				graph,
				ownCheckout,
			),
		).toEqual({
			refusal: "--goal names o/manta#40, another repo's: run it there",
		});
		expect(
			resolveGoal(
				{ form: "issues", refs: [{ repo: null, number: 5 }] },
				map,
				graph,
				ownCheckout,
			),
		).toEqual({
			members: [{ repo: OWN, number: 5, title: "t5" }],
			ranked: [5],
			notice: null,
		});
	});
});
