// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	buildCutOffFault,
	buildCutOffRecord,
	buildNoTierFault,
	buildTicket,
	buildUnrecordedFault,
	CORPUS,
	checkout,
	creates,
	DELETE_RECORD,
	FILED,
	fixture,
	flag,
	LABEL,
	OWN,
	range,
	record,
	run,
	searches,
	sha,
	TIER_LINE,
	TITLE,
	trailerCheckout,
	wholeList,
} from "./lib/report-remeasure-due-testkit.ts";

describe("the re-measure trigger", () => {
	it("is silent below 15 counted commits with no issue filed, and asks the tracker nothing but the search and that issue", () => {
		const fx = fixture({ hits: { "o/fleet": [buildTicket(1, range(1, 14))] } });
		const r = run(fx);
		expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(fx.calls().every((c) => c[1] === "graphql" || c[1] === "list")).toBe(
			true,
		);
	});

	it("counts no commit recorded on this repo's own tracker, still reporting its records and counting its escaped-defect line for an adopter's commit (#3576)", () => {
		const bad = "**Review findings:** base 1234567 reviewed";
		const fx = fixture({
			hits: {
				[OWN]: [
					buildTicket(1, range(1, 20), [bad]),
					{
						number: 2,
						updated: "2026-11-01",
						comments: [`**Escaped defect:** ${sha("c", 35)}`],
					},
				],
				"o/fleet": [
					buildTicket(3, range(21, 14)),
					buildTicket(4, [], [record(35, ["DECLINED: a style nit"])]),
				],
			},
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toBe(
			`UNPARSEABLE: ${OWN}#1 has a record not in \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\`'s form, so its commit is not counted until it is corrected: edit it, or post a record in that form sharing its reviewed tree, or its base and paths: ${bad}\n`,
		);
		expect(r.stdout).toContain("Re-measure due: 15 counted commits. Filed");
		const body = flag(creates(fx)[0], "--body");
		expect(body).not.toContain(`${OWN}#`);
		expect(body).toContain(
			`- o/fleet#4: landed ${sha("c", 35)}, base ${sha("b", 35)}, tree ${sha("e", 35)}; 0 fixed, ticketed or logged, 1 escaped`,
		);
		expect(
			fx
				.calls()
				.filter((c) => c[1]?.startsWith("search/commits?"))
				.map((c) => / repo:(\S+)/.exec(decodeURIComponent(c[1]))?.[1]),
		).toEqual(["o/fleet"]);
	});

	it("refreshes an existing issue below 15 silently, its first line the count less a reverted commit, and never files a second (#3576)", () => {
		const fx = fixture({
			hits: {
				[OWN]: [buildTicket(1, range(1, 18))],
				"o/manta": [buildTicket(2, [19, 20, 21])],
			},
			commits: {
				"o/manta": [
					{
						sha: "e".repeat(40),
						message: `Revert "x"\n\nThis reverts commit ${sha("c", 21).padEnd(40, "0")}.\n`,
					},
				],
			},
			issues: [
				{
					number: 77,
					title: TITLE,
					labels: [{ name: "takes:wayfinder" }],
					closedAt: null,
					createdAt: "2026-11-02T00:00:00Z",
				},
			],
		});
		const r = run(fx);
		expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(creates(fx)).toEqual([]);
		expect(fx.issueBody.body().split("\n")[0]).toMatch(
			/^2 commits on adopter-declared sensitive paths/,
		);
		expect(fx.issueBody.body()).not.toContain(`landed ${sha("c", 21)}`);
	});

	it("files one issue at 15, pooled across repos, listing each commit's repo, base and tree", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [buildTicket(1, range(1, 8))],
				"o/books": [buildTicket(4, range(9, 7))],
			},
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Re-measure due: 15 counted commits. Filed");
		const [create, ...more] = creates(fx);
		expect(more).toEqual([]);
		expect(flag(create, "--title")).toBe(TITLE);
		expect(flag(create, "--label")).toBe(LABEL);
		const body = flag(create, "--body");
		expect(body.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(15);
		expect(body).toContain(
			`- o/fleet#1: landed ${sha("c", 1)}, base ${sha("b", 1)}, tree ${sha("e", 1)}; 1 fixed, ticketed or logged, 0 escaped`,
		);
		expect(body).toContain(`- o/books#4: landed ${sha("c", 15)}`);
		expect(searches(fx).map((q) => /repo:(\S+)/.exec(q)?.[1])).toEqual(CORPUS);
	});

	it.each([
		["open", null],
		["closed", "2026-11-10T00:00:00Z"],
	])(
		"refreshes an existing %s issue on its own Node, never PATH's, and never files a second",
		(_, closedAt) => {
			const fx = fixture({
				hits: { "o/manta": [buildTicket(2, range(1, 16))] },
				issues: [
					{
						number: 77,
						title: TITLE,
						labels: [{ name: "takes:implement" }],
						closedAt,
						createdAt: "2026-11-02T00:00:00Z",
					},
				],
			});
			const decoy = path.join(fx.root, "decoy-bin");
			fs.mkdirSync(decoy);
			fs.writeFileSync(path.join(decoy, "node"), "#!/bin/sh\nexit 1\n", {
				mode: 0o755,
			});
			const r = run(fx, {
				PATH: `${decoy}${path.delimiter}${process.env.PATH}`,
			});
			expect(r.code).toBe(0);
			expect(r.stdout).toContain("Refreshed #77");
			expect(creates(fx)).toEqual([]);
			expect(fx.issueBody.calls()).toEqual([
				expect.stringMatching(/^replace 77 --file /),
			]);
			expect(fx.issueBody.body()).toContain("16 commits");
		},
	);

	it("does not count a commit whose only finding was declined, even above a quoted FIXED line in the same comment", () => {
		const declined = record(15, ["DECLINED: a rename the precedent rules out"]);
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 14), [
						`${declined}\n\nAs the earlier review put it:\n- FIXED: something else`,
					]),
				],
			},
		});
		expect(run(fx).stdout).toBe("");
	});

	it("counts that commit once an escaped defect, filed on another repo's ticket, names it", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 14), [
						record(15, ["DECLINED: a rename the precedent rules out"]),
					]),
				],
				"o/manta": [
					{
						number: 9,
						updated: "2026-11-05",
						comments: [
							`**Escaped defect:** ${sha("c", 15).slice(0, 7)} — the scan missed a token in a URL`,
						],
					},
				],
			},
		});
		const r = run(fx);
		expect(r.stdout).toContain("15 counted commits");
		expect(flag(creates(fx)[0], "--body")).toContain(
			`- o/fleet#1: landed ${sha("c", 15)}, base ${sha("b", 15)}, tree ${sha("e", 15)}; 0 fixed, ticketed or logged, 1 escaped`,
		);
	});

	it("counts neither an ordinary review report under an escalated tier, a record with no escalated tier above it, nor one commit twice by a short and a full sha", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [
					{
						number: 3,
						updated: "2026-11-01",
						comments: [record(20), "**Review tier:** standard", record(21)],
					},
					buildTicket(5, range(1, 13), [
						"Review findings (two-axis /code-review, base bd3ee808):\n- FIXED in 9f1eb8e7: a test title overclaimed",
						record(14, undefined, sha("c", 14).slice(0, 7)),
						record(14),
					]),
				],
			},
		});
		expect(run(fx).stdout).toBe("");
	});

	it("reports a record it cannot parse under an escalated tier, and neither a backticked mention, one under a standard tier, nor a close draft a parsed record of its tree supersedes (#3064)", () => {
		const bad = `**Review findings:** base ${sha("b", 1)}, reviewed ${sha("e", 1)} (pinned at refs/reviewed/${sha("e", 1)}), landed ${sha("c", 1)}`;
		const fx = fixture({
			hits: {
				"o/fleet": [
					{
						number: 7,
						updated: "2026-11-01",
						comments: [
							"**Review tier:** standard",
							bad,
							TIER_LINE,
							"The `**Review findings:**` comment names three shas.",
							`${bad}\n- FIXED: a leak in the log line (Focus)`,
						],
					},
					buildTicket(
						8,
						[2],
						[
							`**Review findings:** base ${sha("b", 2)}, reviewed ${sha("e", 2)}, landed LANDED`,
						],
					),
				],
			},
		});
		const r = run(fx);
		const fault = `o/fleet#7 has a record not in \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\`'s form, so its commit is not counted until it is corrected: edit it, or post a record in that form sharing its reviewed tree, or its base and paths: ${bad}`;
		expect(r).toEqual({
			code: 0,
			stdout: "",
			stderr: `UNPARSEABLE: ${fault}\n`,
		});
		expect(readGuardErrorsLog(fx.config)).toContain(
			`report-remeasure-due\t${fault}`,
		);
	});

	it("reports a record with disposition lines past the line ending its list, under a counted tier, where no later record restates it: none, another commit's from its base and paths, one holding fewer lines or one under a standard tier (#3847)", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, [], [buildCutOffRecord(1), record(2)]),
					buildTicket(2, [3], [buildCutOffRecord(3)]),
					{
						number: 3,
						updated: "2026-11-01",
						comments: ["**Review tier:** standard", buildCutOffRecord(4)],
					},
					buildTicket(
						4,
						[],
						[
							buildCutOffRecord(5, "scripts/a.js"),
							record(5, wholeList, sha("d", 5), "scripts/a.js").replace(
								`reviewed ${sha("e", 5)}`,
								`reviewed ${sha("f", 5)}`,
							),
						],
					),
					buildTicket(
						5,
						[],
						[buildCutOffRecord(6), record(6, ["FIXED: a leak"])],
					),
					buildTicket(
						6,
						[],
						[
							buildCutOffRecord(7),
							"**Review tier:** standard",
							record(7, wholeList),
						],
					),
				],
			},
		});
		expect(run(fx)).toEqual({
			code: 0,
			stdout: "",
			stderr: [
				`CUT OFF: ${buildCutOffFault(1, 1)}`,
				`CUT OFF: ${buildCutOffFault(2, 3)}`,
				buildNoTierFault("o/fleet#3", sha("c", 4), "the tier standard"),
				`CUT OFF: ${buildCutOffFault(4, 5)}`,
				`CUT OFF: ${buildCutOffFault(5, 6)}`,
				`CUT OFF: ${buildCutOffFault(6, 7)}`,
				buildNoTierFault("o/fleet#6", sha("c", 7), "the tier standard"),
			]
				.map((fault) => `${fault}\n`)
				.join(""),
		});
		expect(readGuardErrorsLog(fx.config)).toContain(
			`report-remeasure-due\t${buildCutOffFault(1, 1)}`,
		);
	});

	it("goes silent on a later record of the same review with its list intact, counting that list alone, by its tree or its base and paths (#3847)", () => {
		const paths = "scripts/a.js";
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 13), [
						buildCutOffRecord(14),
						record(14, wholeList),
						buildCutOffRecord(15, paths),
						record(15, wholeList, sha("c", 15), paths).replace(
							`reviewed ${sha("e", 15)}`,
							`reviewed ${sha("f", 15)}`,
						),
					]),
				],
			},
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toBe("");
		expect(r.stdout).toContain("15 counted commits");
		const body = flag(creates(fx)[0], "--body");
		for (const n of [14, 15])
			expect(body).toMatch(
				new RegExp(`landed ${sha("c", n)},.*; 3 fixed, ticketed or logged`),
			);
	});

	it("reports a record with a note after its landed sha, never reading it pathless, and counts its commit once, with paths, under the record of its tree, or of its base and paths, that supersedes it (#3541)", () => {
		const noted = record(15).replace(
			/landed (\S+)/,
			"landed $1 (queued on landing), paths lib/pricing/quote.ts",
		);
		const fault = `o/fleet#2 has a record not in \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\`'s form, so its commit is not counted until it is corrected: edit it, or post a record in that form sharing its reviewed tree, or its base and paths: ${noted.split("\n")[0]}`;
		const alone = run(
			fixture({
				hits: {
					"o/fleet": [
						buildTicket(1, range(1, 14)),
						buildTicket(2, [], [noted]),
					],
				},
			}),
		);
		expect(alone).toEqual({
			code: 0,
			stdout: "",
			stderr: `UNPARSEABLE: ${fault}\n`,
		});
		const stray = record(18, undefined, "LANDED_SHA", "a.ts").replace(
			sha("b", 18),
			sha("b", 17),
		);
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 14)),
					buildTicket(
						2,
						[],
						[noted, record(15, undefined, undefined, "lib/pricing/quote.ts")],
					),
					buildTicket(
						3,
						[],
						[
							record(16, undefined, "LANDED_SHA", "a.ts,b.ts").replace(
								sha("e", 16),
								sha("c", 16),
							),
							record(16, undefined, undefined, "b.ts a.ts"),
						],
					),
					buildTicket(4, [], [record(17, undefined, undefined, "b.ts"), stray]),
				],
			},
		});
		const r = run(fx);
		expect(r.stderr).toBe(
			`UNPARSEABLE: o/fleet#4 has a record not in \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\`'s form, so its commit is not counted until it is corrected: edit it, or post a record in that form sharing its reviewed tree, or its base and paths: ${stray.split("\n")[0]}\n`,
		);
		expect(r.stdout).toContain("17 counted commits");
		expect(flag(creates(fx)[0], "--body")).toContain(
			`- o/fleet#2: landed ${sha("c", 15)}, base ${sha("b", 15)}, tree ${sha("e", 15)}, paths lib/pricing/quote.ts; 1 fixed, ticketed or logged, 0 escaped`,
		);
	});

	it("reports a record naming the tree its landed commit carries on its paths, judged in the checkout tracking its repo, and not one naming the pre-fix tree, one posted before the rule, one naming no paths, nor one that fixed nothing (#3444)", () => {
		const fx = fixture({ hits: {} });
		const rev = checkout(fx);
		const base = rev("base");
		const preFix = rev("refs/pre-fix");
		const landed = [1, 2, 3, 4, 5].map((n) => rev(`l${n}`));
		const tree = (c: string) => rev(`${c}^{tree}`);
		const line = (
			reviewed: string,
			l: string,
			paths = ", paths quote.ts",
			disposed = "FIXED: a leak in the log line",
		) =>
			[
				`**Review findings:** base ${base}, reviewed ${reviewed}, landed ${l}${paths}`,
				`- ${disposed} (Focus)`,
			].join("\n");
		fx.setHits({
			[OWN]: [
				{
					number: 7,
					updated: "2026-11-01",
					comments: [
						TIER_LINE,
						line(tree(landed[0]), landed[0]),
						line(preFix, landed[1]),
						line(tree(landed[2]), landed[2], ""),
						line(
							tree(landed[4]),
							landed[4],
							undefined,
							"TICKETED #9: a leak in the log line",
						),
					],
				},
				{
					number: 8,
					updated: "2026-10-28",
					comments: [TIER_LINE, line(tree(landed[3]), landed[3])],
				},
			],
		});
		const r = run(fx);
		const fault = `${OWN}#7 has a record naming reviewed ${tree(landed[0])}, the tree landed ${landed[0]} carries on its paths, so a replay finds none of its fixed defects: post, under a counted tier, a record naming the tree pinned before the first round's dispatch, with its base, paths and landed sha, as \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\` says; where the correction changes its base or paths too, ${DELETE_RECORD}; with no pin taken, no correction exists, so this line stays`;
		expect(r).toEqual({
			code: 0,
			stdout: "",
			stderr: `LANDED TREE: ${fault}\n`,
		});
		expect(readGuardErrorsLog(fx.config)).toContain(
			`report-remeasure-due\t${fault}`,
		);
	});

	it("counts only what main holds: silent on a sha queued on a queue ref, and reporting one on neither ref until a record of the same review names one that is on main (#3846)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const [corrected, onMain, queued, replaced, lost] = trailerCheckout(fx, [
			{ file: "a.txt" },
			{ file: "b.txt" },
			{ file: "c.txt" },
			{ file: "d.txt" },
			{ file: "e.txt" },
		]) as [string, string, string, string, string];
		const code = path.join(fx.root, "manta");
		gitTrimmedIn(
			code,
			"push",
			"-qf",
			"--no-verify",
			"origin",
			`${onMain}:refs/heads/main`,
		);
		gitTrimmedIn(
			code,
			"push",
			"-q",
			"--no-verify",
			"origin",
			`${queued}:refs/heads/queue/s`,
		);
		const unheld = "d".repeat(40);
		fx.setHits({
			"o/manta": [
				buildTicket(1, [], [record(1, undefined, onMain)]),
				buildTicket(
					2,
					[],
					[record(2, undefined, replaced), record(2, undefined, corrected)],
				),
				buildTicket(3, [], [record(3, undefined, queued)]),
				buildTicket(4, [], [record(4, undefined, lost)]),
				buildTicket(5, [], [record(5, undefined, unheld)]),
			],
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr.split("\n")).toEqual([
			`OFF MAIN: o/manta#4 has a record naming landed ${lost}, which never reached main, so its commit is not counted until it is corrected: post a record naming the sha it landed under, under a counted tier, sharing its reviewed tree, or its base and paths, as \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\` says; where the correction changes both, ${DELETE_RECORD}`,
			expect.stringMatching(
				new RegExp(`^UNJUDGED: o/manta#5: could not walk landed ${unheld} `),
			),
			"",
		]);
		expect(readGuardErrorsLog(fx.config)).toContain(
			"report-remeasure-due\to/manta#4 has a record naming landed",
		);
		const body = fx.issueBody.body();
		expect(body.split("\n")[0]).toMatch(/^2 commits on adopter-declared/);
		for (const landed of [onMain, corrected])
			expect(body).toContain(`landed ${landed}`);
		for (const landed of [queued, replaced, lost, unheld])
			expect(body).not.toContain(`landed ${landed}`);
	});

	it("takes an escape on a sha queued on a queue ref into no count and no fault, until it lands (#3846)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const [onMain, queued] = trailerCheckout(fx, [
			{ file: "a.txt" },
			{ file: "b.txt" },
		]) as [string, string];
		const code = path.join(fx.root, "manta");
		gitTrimmedIn(
			code,
			"push",
			"-qf",
			"--no-verify",
			"origin",
			`${onMain}:refs/heads/main`,
		);
		gitTrimmedIn(
			code,
			"push",
			"-q",
			"--no-verify",
			"origin",
			`${queued}:refs/heads/queue/s`,
		);
		fx.setHits({
			"o/manta": [
				buildTicket(1, [], [record(1, [], onMain)]),
				buildTicket(
					2,
					[],
					[record(2, [], queued), `**Escaped defect:** ${queued} — a leak`],
				),
			],
		});
		const r = run(fx);
		expect(r.stderr).toBe("");
		expect(fx.issueBody.body().split("\n")[0]).toMatch(/^0 commits on/);
	});

	it("counts a disposition line with no space after its dash (#3846)", () => {
		const tight = record(15, ["x"]).replace("- x (Standards)", "-FIXED: x");
		const fx = fixture({
			hits: { "o/fleet": [buildTicket(1, range(1, 14), [tight])] },
		});
		expect(run(fx).stdout).toContain("15 counted commits");
	});

	it("reports a record its checkout cannot diff as unjudged, one line, and nothing more of it (#3544)", () => {
		const fx = fixture({ hits: {} });
		const rev = checkout(fx);
		const reviewed = "f".repeat(40);
		fx.setHits({
			[OWN]: [
				{
					number: 7,
					updated: "2026-11-01",
					comments: [
						TIER_LINE,
						[
							`**Review findings:** base ${rev("base")}, reviewed ${reviewed}, landed ${rev("HEAD")}, paths quote.ts`,
							"- FIXED: a leak in the log line (Focus)",
						].join("\n"),
					],
				},
			],
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stdout).toBe("");
		expect(r.stderr).toMatch(
			new RegExp(
				`^UNJUDGED: ${OWN}#7: could not diff reviewed ${reviewed} against landed ${rev("HEAD")} in \\S+, so whether its record names the landed tree is not judged until that checkout holds both, or a record under a counted tier with its base, paths and landed sha names a tree it holds — [^\\n]+\\n$`,
			),
		);
		expect(readGuardErrorsLog(fx.config)).toContain(
			`report-remeasure-due\t${OWN}#7: could not diff`,
		);
	});

	it("counts a commit by its Review-Tier: trailer with no record, once where a record names it too, and reports a malformed trailer and a sensitive commit carrying neither, older than the repo's first trailer too (#3664, #3714)", () => {
		const fx = fixture({
			hits: {},
			issues: [
				{
					number: 77,
					title: TITLE,
					labels: [{ name: "takes:wayfinder" }],
					closedAt: null,
					createdAt: "2026-11-02T00:00:00Z",
				},
			],
		});
		const trailer = (n: number) =>
			`escalated; areas=secrets; base=${"b".repeat(40)}; tree=${String(n).repeat(40)}; paths=lib/secret.js`;
		const [earliest, alone, both, neither, , declined, malformed] =
			trailerCheckout(fx, [
				{ file: "lib/secret.js" },
				{ file: "lib/secret.js", trailer: trailer(1) },
				{ file: "lib/secret.js", trailer: trailer(2) },
				{ file: "lib/secret.js" },
				{ file: "app/page.tsx" },
				{ file: "lib/secret.js" },
				{ file: "lib/secret.js", trailer: "escalated; no fields" },
			]);
		fx.setHits({
			"o/manta": [
				{
					number: 9,
					updated: "2026-11-05",
					comments: [
						`**Escaped defect:** ${alone} — the scan missed a token in a URL`,
						TIER_LINE,
						record(2, undefined, both),
						record(5, ["DECLINED: a rename the precedent rules out"], declined),
					],
				},
			],
		});
		const r = run(fx);
		const fault = buildUnrecordedFault(neither);
		expect(r).toEqual({
			code: 0,
			stdout: "",
			stderr: `UNPARSEABLE: o/manta@${malformed} has a Review-Tier: trailer not in scripts/review-hold-gate.js's form, so it is not counted by it: escalated; no fields\nUNRECORDED: ${fault}\nUNRECORDED: ${buildUnrecordedFault(earliest)}\n`,
		});
		expect(readGuardErrorsLog(fx.config)).toContain(
			`report-remeasure-due\t${fault}`,
		);
		const body = fx.issueBody.body();
		expect(body.split("\n")[0]).toMatch(
			/^2 commits on adopter-declared sensitive paths/,
		);
		expect(body).toContain(
			`- o/manta#9: landed ${both}, base ${sha("b", 2)}, tree ${sha("e", 2)}; 1 fixed, ticketed or logged, 0 escaped`,
		);
		expect(body).toContain(
			`- o/manta@${alone}: Review-Tier: trailer alone, base ${"b".repeat(40)}, committed tree ${"1".repeat(40)}, paths lib/secret.js; 1 escaped`,
		);
		expect(body).not.toContain(`@${both}`);
	});
});
