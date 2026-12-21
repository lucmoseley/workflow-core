// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileBumps, withBumpStub } from "./lib/release-plugin-bump-testkit.ts";
import { dir, SCRIPT } from "./lib/release-plugin-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("release-plugin", () => {
	it("files nothing on a tracker whose open bumps it cannot read, and files the next", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, ["o/garbled-repo", "o/r"]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("filed bump issues: o/r\n");
			expect(r.stdout).toContain(
				"retry: gh api 'repos/o/garbled-repo/issues?state=open&labels=takes:implement&per_page=100'",
			);
			expect(calls()).not.toContain("repos/o/garbled-repo/issues -f");
		}));

	it("files one bump per tracker where two adopter checkouts share it, and none on the core's (#5229)", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, ["o/r", "O/R", "core:o/core"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("filed bump issues: o/r\n");
			expect(calls().match(/POST repos\/[^ ]+\/issues -f/gi)).toHaveLength(1);
		}));

	it("fails the run where an adopter's tracker will not resolve, and files the rest (#5229)", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, [null, "o/r"]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("filed bump issues: o/r\n");
			expect(r.stdout).toMatch(/a0 \(.+\)\n {4}retry: declare "tracker" in /);
		}));

	it("says so where no adopter checkout but the core is found, naming each one left out", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, ["core:o/core", "worktree:"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toMatch(
				/bump issue skipped: .+a1 \(not a main checkout\)\n/,
			);
			expect(r.stdout).toContain(
				"filed bump issues: none, since no adopter checkout other than workflow-core is under",
			);
		}));

	it("reports an unreadable home as a tracker failure after the cut, not a refusal (#242)", () =>
		withBumpStub("[]", (gh) => {
			const r = runInProcess(SCRIPT, ["--file-bump-issues"], {
				cwd: dir,
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: dir,
					HOME: path.join(dir, "no-such-home"),
					WFC_GH: gh,
				},
			});
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("tagged v2.3.4");
			expect(r.stdout).toMatch(/failed bump issues:\n {2}.+no-such-home \(/);
		}));
});
