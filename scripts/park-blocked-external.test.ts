// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	claimIssue,
	isIssueHeld,
	readGhCalls,
	run,
	setUpParkStub,
	stubGh,
} from "./lib/park-blocked-testkit.ts";

setUpParkStub();

describe("waiting:external needs a gate", () => {
	const gateOn =
		"**Gated on:** the vendor ships v2 — check: npm view vendor version — abandon if: the vendor folds\n**Gate basis:** the vendor names no date";

	it.each([
		["a Gated on line", { body: gateOn }],
		["a Gated on line with no basis", { body: gateOn.split("\n")[0] }],
		["an open native blocker", { edges: [{ state: "open" }] }],
		[
			"an open Blocked on issue",
			{ body: "**Blocked on** #40", states: { 40: "open" } },
		],
		[
			"an open Blocked on issue in another repo",
			{ body: "**Blocked on** acme/lib#40", states: { 40: "open" } },
		],
		[
			"an open Blocked on issue beside an unreadable one",
			{
				body: "**Blocked on** #41, acme/lib#40",
				states: { 41: "open" },
				failPath: "/issues/40",
			},
		],
	])("parks an issue held by %s", (_, opts) => {
		claimIssue(9);
		stubGh({ labels: ["takes:implement"], ...opts });
		const r = run(["9", "waiting:external", "blocked on a vendor"]);
		expect(r.code).toBe(0);
		expect(readGhCalls().some((c) => c.startsWith("issue edit"))).toBe(true);
		expect(isIssueHeld(9)).toBe(false);
	});

	it.each([
		["nothing", {}],
		["a closed native blocker", { edges: [{ state: "closed" }] }],
		[
			"a closed Blocked on issue",
			{ body: "**Blocked on** #40", states: { 40: "closed" } },
		],
	])(
		"refuses an issue held by %s, printing the rule and writing nothing",
		(_, opts) => {
			claimIssue(9);
			stubGh({ labels: ["takes:implement"], ...opts });
			const r = run(["9", "waiting:external", "blocked on a vendor"]);
			expect(r.code).toBe(3);
			expect(r.stderr).toContain(
				"A ticket you find not ready gets its gate written",
			);
			expect(r.stderr).toContain(
				"no open blocked-by edge, no open **Blocked on** issue, no holding **Gated until:** or **Gated on:** line",
			);
			expect(r.stderr).toContain("link-blocker.js 9 <blocker>");
			expect(r.stderr).toContain("issue-body.js append 9");
			expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
				false,
			);
			expect(isIssueHeld(9)).toBe(true);
		},
	);

	it("refuses where the blockers cannot be read, writing nothing", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:implement"], apiFails: true });
		const r = run(["9", "waiting:external", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("blockers are unreadable");
		expect(r.stderr).toContain("re-run, or read them yourself: gh api");
		expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
			false,
		);
	});

	it("refuses where a Blocked on issue cannot be read, naming it", () => {
		claimIssue(9);
		stubGh({
			labels: ["takes:implement"],
			body: "**Blocked on** acme/lib#40",
			failPath: "/issues/40",
		});
		const r = run(["9", "waiting:external", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("**Blocked on** acme/lib#40 is unreadable");
		expect(r.stderr).toContain(
			"re-run, or read it yourself: gh issue view 40 --repo acme/lib",
		);
		expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
			false,
		);
	});

	it("judges a bare Blocked on issue off the open list, reading no issue", () => {
		claimIssue(9);
		stubGh({
			labels: ["takes:implement"],
			body: "**Blocked on** #40",
			states: { 40: "open" },
		});
		expect(run(["9", "waiting:external", "why"]).code).toBe(0);
		expect(readGhCalls().some((c) => /^api \S*\/issues\/40\b/.test(c))).toBe(
			false,
		);
	});

	it("judges an own-repo qualified Blocked on issue off the open list, as check-issue-labels.js does", () => {
		claimIssue(9);
		stubGh({
			labels: ["takes:implement"],
			body: "**Blocked on** acme/app#40",
			states: { 40: "open" },
			failPath: "/issues/40",
		});
		expect(run(["9", "waiting:external", "why"]).code).toBe(0);
	});

	it("refuses where the open list cannot be read for a bare Blocked on issue", () => {
		claimIssue(9);
		stubGh({
			labels: ["takes:implement"],
			body: "**Blocked on** #40",
			failPath: "/issues",
		});
		const r = run(["9", "waiting:external", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("**Blocked on** issues are unreadable");
		expect(r.stderr).toContain(
			"re-run, or read them yourself: gh issue list --state open",
		);
		expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
			false,
		);
	});

	it("parks takes:wayfinder without reading any blocker", () => {
		const r = run(["9", "takes:wayfinder", "why"]);
		expect(r.code).toBe(0);
		expect(readGhCalls().some((c) => c.startsWith("api"))).toBe(false);
	});
});
