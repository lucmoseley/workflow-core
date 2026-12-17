// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GATES } from "./lib/precommit-gates.js";
import {
	commit,
	commitCount,
	commitPatch,
	expectHeld,
	expectRefused,
	GATE,
	git,
	halfPatch,
	hold,
	holdRepoPerCase,
	mark,
	PLAIN,
	PRICE,
	quietEnv,
	refusedIn,
	repo,
	SECRET,
	scratch,
	treeOf,
	write,
	writeMarker,
} from "./lib/review-hold-gate-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

holdRepoPerCase();

describe("review-hold-gate.js — wiring", () => {
	it("is a dispatcher program row, gating every commit", () => {
		expect(
			GATES.find((g) => g.script === "scripts/review-hold-gate.js"),
		).toMatchObject({
			kind: "program",
			policy: "gate",
			arm: { always: true },
		});
	});
});

describe("review-hold-gate.js — usage", () => {
	it("exits 2 with its usage on an argument", () => {
		const r = runInProcess(GATE, ["x"], { cwd: repo, env: quietEnv() });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage: review-hold-gate.js");
	});
});

describe("review-hold-gate.js — refusals", () => {
	it("refuses a staged sensitive glob with no marker, naming the area and the rule", () => {
		write(SECRET, "new\n");
		const r = commit([SECRET]);
		expectRefused(r, "there is no marker");
		expect(r.stderr).toContain("Areas touched: secrets.");
	});

	it("refuses a commit in a linked worktree with no marker, naming the area (#4383)", () => {
		const wt = path.join(scratch, "wt");
		git("worktree", "add", "-q", "--detach", wt);
		write(SECRET, "new\n", wt);
		const r = commit([SECRET], { cwd: wt });
		expect(r.stderr).toContain("there is no marker");
		refusedIn(r, wt, "1");
	});

	it("refuses a standard tier, naming it", () => {
		write(SECRET, "new\n");
		mark({ tier: "standard", areas: "secrets", tree: treeOf(["--", SECRET]) });
		expectHeld(hold([SECRET]), {
			fault:
				"its tier= is 'standard', and only escalated or mission-critical covers a declared sensitive path",
		});
	});

	it("refuses a marker with no tier= line, as a standard review's marker has", () => {
		write(SECRET, "new\n");
		mark({});
		expectHeld(hold([SECRET]), { fault: "it has no tier= line" });
	});

	it("refuses a marker whose areas= misses a matched area, naming the missing one", () => {
		write(SECRET, "new\n");
		write(PRICE, "new\n");
		mark({
			tier: "escalated",
			areas: "secrets",
			tree: treeOf(["--", SECRET, PRICE]),
		});
		const r = hold([SECRET, PRICE]);
		expectHeld(r, {
			areas: "money, secrets",
			fault: "its areas= does not name money",
		});
	});

	it("refuses a stale tree= after an edit made once the marker was written", () => {
		write(SECRET, "reviewed\n");
		mark({ tier: "escalated", areas: "secrets", tree: treeOf(["--", SECRET]) });
		write(SECRET, "edited after review\n");
		expectHeld(hold([SECRET]), {
			fault:
				"its tree= is not the tree this commit carries, so something changed after it was written",
		});
	});

	it("refuses a marker with no paths= line, which the Stop nag would read as a review of every path", () => {
		write(SECRET, "new\n");
		mark({ tier: "escalated", areas: "secrets", tree: treeOf(["--", SECRET]) });
		expectHeld(hold([SECRET]), { fault: "it has no paths= line" });
	});

	it("refuses a marker whose paths= line names nothing, saying so", () => {
		write(SECRET, "new\n");
		mark({
			tier: "escalated",
			areas: "secrets",
			tree: treeOf(["--", SECRET]),
			paths: " , ",
		});
		expectHeld(hold([SECRET]), { fault: "its paths= names no path" });
	});

	it("refuses a marker whose paths= misses a path the commit changes, naming it", () => {
		write(SECRET, "new\n");
		write(PLAIN, "new\n");
		mark({
			tier: "escalated",
			areas: "secrets",
			tree: treeOf(["--", SECRET, PLAIN]),
			paths: SECRET,
		});
		expectHeld(hold([SECRET, PLAIN]), {
			fault: `its paths= does not name ${PLAIN}`,
		});
	});

	it("refuses a --patch commit whose whole path changed after write-review-marker.js wrote its marker", () => {
		const patch = halfPatch();
		write(PRICE, "new\n");
		expect(writeMarker(patch).status).toBe(0);
		write(PRICE, "newer\n");
		const r = commitPatch(patch, [PRICE]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("its tree= is not the tree this commit carries");
		expect(r.stderr).toContain("rule:review-hold");
		expect(commitCount()).toBe("2");
	});
});
