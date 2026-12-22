// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildTicket,
	comments,
	commit,
	git,
	held,
	run,
	setUpSpecRepo,
} from "./lib/spec-commits-testkit.ts";

describe("spec-commits CLI", () => {
	setUpSpecRepo();

	it("lists the spec's commits since it was filed, and one git show over them", () => {
		const r = run([buildTicket(11), buildTicket(12)]);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"2 commit(s) cite #10 or its 2 ticket(s) (#11 #12)",
		);
		expect(r.out).toContain("Build the first ticket");
		expect(r.out).not.toContain("neighbour");
		expect(r.out).not.toContain("Inherited");
		expect(r.out).toMatch(/git show [0-9a-f]{12} [0-9a-f]{12}\n/);
	});

	it("lists the commits citing a ticket that has no sub-issues", () => {
		commit("t.js", "Build the unit's next slice (#10)", "2026-09-05T00:00:00Z");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("1 commit(s) cite #10 (no ticket)");
		expect(r.out).toContain("Build the unit's next slice");
		expect(r.out).not.toContain("first ticket");
		expect(r.out).toMatch(/git show [0-9a-f]{12}\n/);
	});

	it("says a spec no commit cites is decision-only and skips the review", () => {
		const r = run([buildTicket(50)]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("a decision-only spec. Skip the review");
		expect(r.out).not.toContain("git show");
	});

	it("warns while a ticket is still open, naming it", () => {
		expect(run([buildTicket(11), buildTicket(12, "open")]).out).toContain(
			"#12 still open",
		);
	});

	it("names the newest listed commit for the triage comment's Reviewed through line (#897)", () => {
		const r = run([buildTicket(11), buildTicket(12)], ["--json"]);
		const out = JSON.parse(r.stdout);
		expect(out.reviewedThrough).toBe(out.commits.at(-1).sha);
		expect(run([buildTicket(11), buildTicket(12)]).out).toContain(
			`**Reviewed through:** ${out.reviewedThrough}`,
		);
	});

	it("skips another tracker's citation, and does not read #11 out of #110", () => {
		commit(
			"x.js",
			"Not ours: mantahostels#11, design-vault#12, a/#11 or ##12",
			"2026-09-05T00:00:00Z",
		);
		commit("y.js", "Other work (#110)", "2026-09-06T00:00:00Z");
		const out = JSON.parse(
			run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
		);
		expect(out.commits.map((c: { subject: string }) => c.subject)).toEqual([
			"Build the first ticket (#11)",
			"Fix as review found (#12 review)",
		]);
	});

	it("reads a citation in the body, and lists a file two commits touch once", () => {
		commit("a.js", "Second pass", "2026-09-05T00:00:00Z", "Body cites #11.");
		const out = JSON.parse(
			run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
		);
		expect(out.commits.map((c: { subject: string }) => c.subject)).toEqual([
			"Build the first ticket (#11)",
			"Fix as review found (#12 review)",
			"Second pass",
		]);
		expect(out.files.map((f: { path: string }) => f.path)).toEqual([
			"a.js",
			"b.js",
		]);
	});

	describe("an archive container under the spec (#4087)", () => {
		const buildContainer = (state = "closed") => ({
			...buildTicket(50, state),
			title: "Archive: closed children of #10",
		});

		it("lists the commits its tickets cite and the shas their closes name, not the container", () => {
			commit("u.js", "Uncited work", "2026-09-05T00:00:00Z");
			const sha = git(["rev-parse", "HEAD"]).trim();
			held[50] = [buildTicket(12), buildTicket(13)];
			comments[13] = [
				{ body: `Done in ${sha.slice(0, 9)}.\n\n**Door:** two-way.` },
			];
			const r = run([buildTicket(11), buildContainer()], ["--json"]);
			expect(r.status).toBe(0);
			const out = JSON.parse(r.stdout);
			expect(out.tickets).toEqual([11, 12, 13]);
			expect(out.commits.map((c: { subject: string }) => c.subject)).toEqual([
				"Build the first ticket (#11)",
				"Fix as review found (#12 review)",
				"Uncited work",
			]);
			expect(out.commits.at(-1).route).toEqual({ by: "named", ticket: 13 });
		});

		it("lists the tickets of every numbered container (#8327)", () => {
			held[50] = [buildTicket(12)];
			held[51] = [buildTicket(13)];
			const r = run(
				[
					buildTicket(11),
					buildContainer(),
					{ ...buildTicket(51), title: "Archive 2: closed children of #10" },
				],
				["--json"],
			);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).tickets).toEqual([11, 12, 13]);
		});

		it("does not call an open container unfinished work", () => {
			held[50] = [buildTicket(12)];
			const r = run([buildTicket(11), buildContainer("open")], ["--json"]);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).open).toEqual([]);
		});

		it("leaves a child alone titled as another map's container", () => {
			const r = run(
				[
					buildTicket(11),
					{ ...buildTicket(12), title: "Archive: closed children of #99" },
				],
				["--json"],
			);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).tickets).toEqual([11, 12]);
		});
	});

	describe("a child holding sub-issues under no archive title", () => {
		const buildParent = (number: number, total: number, title: string) => ({
			...buildTicket(number),
			title,
			sub_issues_summary: { total },
		});

		it("names a hand-made container and how to list what it holds, not expanding it", () => {
			held[50] = [buildTicket(12)];
			const r = run([
				buildTicket(11),
				buildParent(50, 1, "Archival container for map #10's closed history"),
			]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				'NOTE: #50 "Archival container for map #10\'s closed history" holds 1 sub-issue(s)',
			);
			expect(r.stdout).toContain(
				"gh api repos/{owner}/{repo}/issues/50/sub_issues",
			);
			expect(r.stdout).not.toContain("#12 review");
		});

		it("does not read a real sub-spec's tickets as the spec's own", () => {
			held[12] = [buildTicket(13)];
			const r = run(
				[buildParent(12, 1, "Spec: a part of the work")],
				["--json"],
			);
			expect(r.status).toBe(0);
			const out = JSON.parse(r.stdout);
			expect(out.tickets).toEqual([12]);
			expect(out.unexpanded).toEqual([
				{ number: 12, title: "Spec: a part of the work", total: 1 },
			]);
		});

		it("names one inside the archive container, but not the container", () => {
			held[50] = [buildParent(12, 2, "A ticket with follow-ups")];
			const r = run(
				[buildParent(50, 1, "Archive: closed children of #10")],
				["--json"],
			);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).unexpanded).toEqual([
				{ number: 12, title: "A ticket with follow-ups", total: 2 },
			]);
		});

		it("does not call the spec decision-only while a child's sub-issues are unread", () => {
			const r = run([buildParent(77, 3, "Hand-made")]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain('NOTE: #77 "Hand-made" holds 3 sub-issue(s)');
			expect(r.stdout).toContain("Read the sub-issues noted above");
			expect(r.stdout).not.toContain("Skip the review");
		});

		it("notes nothing for a child GitHub counts as holding none", () => {
			const r = run([buildParent(11, 0, "A plain ticket")], ["--json"]);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).unexpanded).toEqual([]);
		});
	});

	it("ignores a sub-issue filed in another repo", () => {
		const r = run(
			[
				buildTicket(11),
				buildTicket(12, "closed", "https://api.github.com/repos/o/there"),
			],
			["--json"],
		);
		const out = JSON.parse(r.stdout);
		expect(out.tickets).toEqual([11]);
		expect(out.commits).toHaveLength(1);
	});
});
