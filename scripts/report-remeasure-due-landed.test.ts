import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	buildTicket,
	buildUnrecordedFault,
	checkout,
	DELETE_RECORD,
	FILED,
	fixture,
	OWN,
	range,
	record,
	run,
	sha,
	TIER_LINE,
	TITLE,
	trailerCheckout,
} from "./lib/report-remeasure-due-testkit.ts";

describe("the re-measure trigger", () => {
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
