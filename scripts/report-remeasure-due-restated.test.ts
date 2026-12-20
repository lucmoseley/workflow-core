// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import {
	buildCutOffFault,
	buildTicket,
	CORPUS,
	creates,
	FLOOR,
	fixture,
	flag,
	range,
	record,
	run,
	searches,
	sha,
	TITLE,
} from "./lib/report-remeasure-due-testkit.ts";

describe("the re-measure trigger", () => {
	interface ReviewShas {
		base?: number;
		tree?: number;
		landed?: number;
	}
	const reviewOf = (
		disposed: string[],
		{ base = 15, tree = 15, landed = 15 }: ReviewShas = {},
	) =>
		record(15, disposed, sha("c", landed), "a.ts")
			.replace(sha("b", 15), sha("b", base))
			.replace(sha("e", 15), sha("e", tree));
	const filedRow = (
		fixed: number,
		{ base = 15, tree = 15, landed = 15 }: ReviewShas = {},
	) =>
		`- o/fleet#1: landed ${sha("c", landed)}, base ${sha("b", base)}, tree ${sha("e", tree)}, paths a.ts; ${fixed} fixed, ticketed or logged, 0 escaped`;
	const threeLines = ["FIXED: a leak", "FIXED: a lock", "TICKETED #9: a race"];
	const cutOffReview = `${reviewOf(["FIXED: a leak"])}\n- FIXED: a lock (Standards)\n- TICKETED #9: a race (Standards)`;
	const fileTicket = (others: number, comments: string[]) => {
		const fx = fixture({
			hits: { "o/fleet": [buildTicket(1, range(1, others), comments)] },
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("15 counted commits");
		return { stderr: r.stderr, body: flag(creates(fx)[0], "--body") };
	};

	it.each([
		["the same list", threeLines, 3],
		["fewer lines", ["FIXED: a leak"], 1],
	])(
		"takes a later record of the same review, its tree and landed sha the earlier's and its base another, in place of one with no fault, holding %s (#3993)",
		(_, disposed, fixed) => {
			const { stderr, body } = fileTicket(14, [
				reviewOf(threeLines),
				reviewOf(disposed, { base: 16 }),
			]);
			expect(stderr).toBe("");
			expect(body).toContain(filedRow(fixed, { base: 16 }));
		},
	);

	it("takes a later record of the same base, paths and landed sha, its tree another, in place of one with no fault (#3993)", () => {
		const { body } = fileTicket(14, [
			reviewOf(threeLines),
			reviewOf(threeLines, { tree: 16 }),
		]);
		expect(body).toContain(filedRow(3, { tree: 16 }));
	});

	it("drops a restated record's base and tree with its count, not only its count (#3993)", () => {
		const { stderr, body } = fileTicket(14, [
			cutOffReview,
			reviewOf(threeLines, { base: 16 }),
		]);
		expect(stderr).toBe("");
		expect(body).toContain(filedRow(3, { base: 16 }));
	});

	it("keeps the earlier record's replay and longer landed sha where the later replacing it lacks them (#3993)", () => {
		const pathless = fileTicket(14, [
			reviewOf(threeLines),
			record(15, ["FIXED: a leak"]),
		]);
		expect(pathless.body).toContain(filedRow(1));
		const short = fileTicket(14, [
			reviewOf(threeLines),
			record(15, ["FIXED: a leak"], sha("c", 15).slice(0, 7), "a.ts"),
		]);
		expect(short.body).toContain(filedRow(1));
	});

	it("replaces nothing with a later record that has a fault, summing both and reporting it (#3993)", () => {
		const { stderr, body } = fileTicket(14, [
			reviewOf(threeLines),
			cutOffReview,
		]);
		expect(stderr).toBe(`CUT OFF: ${buildCutOffFault(1, 15)}\n`);
		expect(body).toContain(filedRow(4));
	});

	it("counts two commits from one ticket apart (#3993)", () => {
		const other = { base: 16, tree: 16, landed: 16 };
		const { body } = fileTicket(13, [
			reviewOf(threeLines),
			reviewOf(["FIXED: a leak"], other),
		]);
		expect(body).toContain(filedRow(3));
		expect(body).toContain(filedRow(1, other));
	});

	it("sums one commit under two reviews, the first's replay standing (#3993)", () => {
		const { body } = fileTicket(14, [
			reviewOf(threeLines),
			reviewOf(["FIXED: a leak"], { base: 16, tree: 16 }),
		]);
		expect(body).toContain(filedRow(4));
	});

	it("halves a window past search's 1,000-result cap until every hit is read", () => {
		const fx = fixture({
			wideDays: 5,
			hits: {
				"o/fleet": range(1, 15).map((n) => ({
					...buildTicket(n, [n]),
					updated: `2026-10-${14 + n}`,
				})),
			},
		});
		const r = run(fx);
		expect(r.stdout).toContain("15 counted commits");
		const windows = searches(fx).map(
			(q) => /updated:(\S+)\.\.(\S+)/.exec(q) ?? [],
		);
		expect(windows[0].slice(1)).toEqual([FLOOR, "2026-11-20"]);
		expect(windows.length).toBeGreaterThan(CORPUS.length);
	});

	it("counts every known defect under a record whose list follows a blank line or wraps a bullet, and none under the next record twice (#1698)", () => {
		const spaced = record(14, [
			"DECLINED: a rename the precedent rules out",
			"TICKETED #40: a lock never released",
		]).replace("\n", "\n\n");
		const wrapped = record(15, [
			"FIXED: a token left in the log line,\n  which the scan never read",
			"TICKETED #41: a second leak",
		]);
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 13), [
						`${spaced.replace(/\nStandards 1.*$/, "")}\n\n  ${wrapped}`,
					]),
				],
			},
		});
		const r = run(fx);
		expect(r.stdout).toContain("15 counted commits");
		const body = flag(creates(fx)[0], "--body");
		expect(body).toContain(
			`landed ${sha("c", 14)}, base ${sha("b", 14)}, tree ${sha("e", 14)}; 1 fixed, ticketed or logged`,
		);
		expect(body).toContain(
			`landed ${sha("c", 15)}, base ${sha("b", 15)}, tree ${sha("e", 15)}; 2 fixed, ticketed or logged`,
		);
	});

	it("fails open, logging the fault, where a window's pages return fewer hits than its count (#1698)", () => {
		const fx = fixture({ short: true, hits: {} });
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(
			/^FAILED OPEN: could not read the corpus — .*0 of 1 hits — recorded in the guard-error log\.\nNothing was filed; the next day's run retries\.\n$/,
		);
		expect(readGuardErrorsLog(fx.config)).toMatch(
			/report-remeasure-due\tcould not read the corpus — .*0 of 1 hits/,
		);
		expect(creates(fx)).toEqual([]);
	});

	it("drops a commit whose revert is on its tracker's main, but not one whose revert was itself reverted (#3395)", () => {
		const full = (n: number) => sha("c", n).padEnd(40, "0");
		const buildRevert = (by: string, of: string) => ({
			sha: by,
			message: `Revert "x"\n\nThis reverts commit ${of}.\n`,
		});
		const revertOf7 = "a".repeat(40);
		const commits = {
			"o/fleet": [
				buildRevert(revertOf7, full(7)),
				buildRevert("d".repeat(40), revertOf7),
			],
			"o/manta": [buildRevert("e".repeat(40), full(17))],
		};
		const fx = fixture({
			hits: {
				"o/fleet": [buildTicket(1, range(1, 15))],
				"o/manta": [buildTicket(2, [17])],
			},
			commits,
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Re-measure due: 15 counted commits. Filed");
		const body = flag(creates(fx)[0], "--body");
		expect(body).not.toContain(`landed ${sha("c", 17)}`);
		expect(body).toContain(`landed ${sha("c", 7)}`);
		expect(
			fx
				.calls()
				.filter((c) => c[1]?.startsWith("search/commits?"))
				.map((c) => / repo:(\S+)/.exec(decodeURIComponent(c[1]))?.[1]),
		).toEqual(["o/fleet", "o/manta"]);
		const below = fixture({
			hits: {
				"o/fleet": [buildTicket(1, range(1, 14))],
				"o/manta": [buildTicket(2, [17])],
			},
			commits,
		});
		expect(run(below)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(creates(below)).toEqual([]);
	});

	it.each([
		["fails", { commitsFail: true }, "HTTP 502: Bad Gateway"],
		[
			"returns fewer hits than its count",
			{ commitsShort: true },
			"o/fleet: revert search returned 0 of 1 hits",
		],
	])(
		"fails open, logging the fault, where the revert search %s (#3395)",
		(_, opts, why) => {
			const fx = fixture({
				...opts,
				hits: { "o/fleet": [buildTicket(1, range(1, 15))] },
			});
			const r = run(fx);
			expect(r.code).toBe(0);
			expect(r.stderr).toBe(
				`FAILED OPEN: could not read the corpus's reverts — ${why} — recorded in the guard-error log.\nNothing was filed; the next day's run retries.\n`,
			);
			expect(readGuardErrorsLog(fx.config)).toContain(
				`report-remeasure-due\tcould not read the corpus's reverts — ${why}`,
			);
			expect(creates(fx)).toEqual([]);
		},
	);

	it("fails open, logging the fault, where the filing fails (#1698)", () => {
		const fx = fixture({
			createFails: true,
			hits: { "o/fleet": [buildTicket(1, range(1, 15))] },
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toBe(
			`FAILED OPEN: could not file or refresh "${TITLE}" — HTTP 403: Resource not accessible — recorded in the guard-error log.\nThe next day's run retries.\n`,
		);
		expect(readGuardErrorsLog(fx.config)).toContain(
			`report-remeasure-due\tcould not file or refresh "${TITLE}" — HTTP 403`,
		);
	});
});
