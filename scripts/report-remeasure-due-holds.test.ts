import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	buildEscapeTicket,
	buildFiledBody,
	buildMantaFindings,
	buildMantaRecord,
	buildMantaRow,
	buildTicket,
	FILED,
	fixture,
	readCountLine,
	run,
	SHORT_SHA,
	TIER_LINE,
	TWO_COMMIT_TICKET,
	trailerCheckout,
} from "./lib/report-remeasure-due-testkit.ts";

describe("the re-measure trigger", () => {
	it("keeps a record when a covered commit is reverted, dropping only an escape credited through that commit (#3832)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const [base = "", cited = "", tip = ""] = trailerCheckout(
			fx,
			TWO_COMMIT_TICKET,
		);
		fx.setCommits({
			"o/manta": [
				{
					sha: "d".repeat(40),
					message: `Revert "x"\n\nThis reverts commit ${cited}.\n`,
				},
			],
		});
		fx.setHits({
			"o/manta": [
				buildMantaRecord(base, tip, ["TICKETED: a leak (Standards)"]),
			],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(readCountLine(fx)).toMatch(/^1 commits /);
		expect(fx.issueBody.body()).toContain(buildMantaRow(base, tip, 1, 0));
		fx.setHits({
			"o/manta": [buildMantaRecord(base, tip)],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(readCountLine(fx)).toMatch(/^0 commits /);
	});

	it("holds the tracking issue where an unread tracker would lower its count, and refreshes it where it would not (#3832)", () => {
		const fx = fixture({
			hits: { "o/fleet": [buildTicket(1, [1, 2])] },
			issues: FILED,
			body: buildFiledBody(3),
		});
		trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		gitTrimmedIn(
			path.join(fx.root, "manta"),
			"remote",
			"set-url",
			"origin",
			`${fx.root}/gone.git`,
		);
		const held = run(fx);
		expect(held.code).toBe(0);
		expect(fx.issueBody.calls()).toEqual([]);
		expect(fx.issueBody.body()).toBe(buildFiledBody(3));
		expect(held.stderr).toMatch(/^UNREAD: o\/manta: /);
		expect(held.stderr).toContain(
			"HELD: #77 stays at 3 commits, this run reading 2; the next day's run retries\n",
		);
		for (const body of [
			buildFiledBody(2),
			buildFiledBody(1),
			"hand-written, no count",
		]) {
			fs.writeFileSync(fx.issueBody.bodyFile, body);
			const r = run(fx);
			expect(r.code).toBe(0);
			expect(r.stderr).not.toContain("HELD");
			expect(readCountLine(fx)).toMatch(/^2 commits /);
		}
	});

	it("holds the tracking issue where a checkout's config will not read, reporting it unread (#3832)", () => {
		const fx = fixture({
			hits: { "o/fleet": [buildTicket(1, [1, 2])] },
			issues: FILED,
			body: buildFiledBody(3),
		});
		trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		fs.writeFileSync(
			path.join(fx.root, "manta", ".claude", "workflow-core.json"),
			"{ not json",
		);
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("would not read");
		expect(r.stderr).toMatch(/UNREAD: o\/manta: could not read .* under /);
		expect(r.stderr).toContain("HELD: #77 stays at 3 commits");
		expect(fx.issueBody.calls()).toEqual([]);
	});

	it("refreshes on a record's unread range no escape rests on (#3832)", () => {
		const fx = fixture({
			hits: {},
			issues: FILED,
			body: buildFiledBody(3),
		});
		const [, , tip = ""] = trailerCheckout(fx, TWO_COMMIT_TICKET);
		fx.setHits({
			"o/manta": [buildMantaRecord("b".repeat(40), tip, ["FIXED: a leak"])],
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(/^UNREAD: o\/manta#9: could not read/);
		expect(r.stderr).not.toContain("HELD");
		expect(readCountLine(fx)).toMatch(/^1 commits /);
	});

	it("credits a covered escape to a commit recorded by a short sha and then a full one (#3832)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const [base = "", cited = "", tip = ""] = trailerCheckout(
			fx,
			TWO_COMMIT_TICKET,
		);
		fx.setHits({
			"o/manta": [
				{
					number: 9,
					updated: "2026-11-05",
					comments: [
						TIER_LINE,
						buildMantaFindings(base, tip.slice(0, SHORT_SHA)),
						buildMantaFindings(base, tip),
					],
				},
			],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(fx.issueBody.body()).toContain(buildMantaRow(base, tip, 0, 1));
	});

	it("keeps an escape on a surviving covered commit where the record's tip is reverted, dropping the tip's findings and escape (#3832)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const [base = "", cited = "", tip = ""] = trailerCheckout(
			fx,
			TWO_COMMIT_TICKET,
		);
		fx.setCommits({
			"o/manta": [
				{
					sha: "d".repeat(40),
					message: `Revert "x"\n\nThis reverts commit ${tip}.\n`,
				},
			],
		});
		fx.setHits({
			"o/manta": [
				buildMantaRecord(base, tip, ["TICKETED: a leak (Standards)"]),
			],
			"o/fleet": [buildEscapeTicket(cited), buildEscapeTicket(tip, 2)],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(fx.issueBody.body()).toContain(
			`${buildMantaRow(base, tip, 0, 1)}, its tip reverted`,
		);
		fx.setHits({
			"o/manta": [
				buildMantaRecord(base, tip, ["TICKETED: a leak (Standards)"]),
			],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(readCountLine(fx)).toMatch(/^0 commits /);
	});

	it("gives a covered commit carrying a trailer no row of its own, its escape counting on the record (#3832)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const trailer = `escalated; areas=secrets; base=${"b".repeat(40)}; tree=${"1".repeat(40)}; paths=lib/secret.js`;
		const [base = "", cited = "", tip = ""] = trailerCheckout(fx, [
			{ file: "app/page.tsx" },
			{ file: "lib/secret.js", message: "first of the ticket (#9)", trailer },
			{ file: "lib/secret.js", message: "the tip" },
		]);
		fx.setHits({
			"o/manta": [
				buildMantaRecord(base, tip, ["TICKETED: a leak (Standards)"]),
			],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(readCountLine(fx)).toMatch(/^1 commits /);
		expect(fx.issueBody.body()).toContain(buildMantaRow(base, tip, 1, 1));
	});

	it("reports an escape git fails on as unread, not unheld, and holds the count (#3832)", () => {
		const fx = fixture({
			hits: {},
			issues: FILED,
			body: buildFiledBody(1),
		});
		const [cited = ""] = trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		fx.setHits({ "o/fleet": [buildEscapeTicket(cited)] });
		gitTrimmedIn(
			path.join(fx.root, "manta"),
			"config",
			"core.repositoryformatversion",
			"99",
		);
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain(
			`o/manta: could not read escaped ${cited.slice(0, SHORT_SHA)}`,
		);
		expect(r.stderr).not.toContain("UNLOCATED");
		expect(r.stderr).toContain("HELD: #77 stays at 1 commits");
	});

	it("holds the count on a record's unread range too, whose escape it may have lost (#3832)", () => {
		const fx = fixture({
			hits: {},
			issues: FILED,
			body: buildFiledBody(1),
		});
		const [, cited = "", tip = ""] = trailerCheckout(fx, TWO_COMMIT_TICKET);
		fx.setHits({
			"o/manta": [buildMantaRecord("b".repeat(40), tip)],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(/^UNREAD: o\/manta#9: could not read/);
		expect(r.stderr).toContain("HELD: #77 stays at 1 commits");
		expect(fx.issueBody.calls()).toEqual([]);
	});
});
