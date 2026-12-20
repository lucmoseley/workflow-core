// @vitest-environment node
import { execFileSync } from "node:child_process";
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
	buildNoTierFault,
	buildTicket,
	buildUnrecordedFault,
	FILED,
	fixture,
	OWN,
	readCountLine,
	run,
	SHORT_SHA,
	STANDARD_TIER,
	TIER_LINE,
	TWO_COMMIT_TICKET,
	trailerCheckout,
} from "./lib/report-remeasure-due-testkit.ts";

describe("the re-measure trigger", () => {
	it("reports a sensitive commit landed from a linked worktree in a repo with no trailer anywhere, from 591ef1a74's commit time and not before (#3714)", () => {
		const fx = fixture({ hits: {} });
		const [, atInstant] = trailerCheckout(fx, [
			{ file: "lib/secret.js", date: "2026-10-29T14:57:17Z" },
			{ file: "lib/secret.js", date: "2026-10-29T14:57:18Z" },
		]);
		const code = path.join(fx.root, "manta");
		const wt = path.join(fx.root, "wt");
		gitTrimmedIn(code, "worktree", "add", "-q", "-b", "landing", wt);
		fs.writeFileSync(path.join(wt, "lib", "secret.js"), "from a worktree\n");
		gitTrimmedIn(wt, "commit", "-qam", "from a worktree");
		const landed = gitTrimmedIn(wt, "rev-parse", "HEAD");
		gitTrimmedIn(code, "merge", "-q", "--ff-only", "landing");
		gitTrimmedIn(code, "push", "-q", "--no-verify", "origin", "HEAD:main");
		const r = run(fx);
		expect(r).toEqual({
			code: 0,
			stdout: "",
			stderr: `UNRECORDED: ${buildUnrecordedFault(landed)}\nUNRECORDED: ${buildUnrecordedFault(atInstant)}\n`,
		});
	});

	it("judges origin/main, the commits a checkout behind it has not fetched and the sensitive paths declared there, and never its own commits off main (#3819)", () => {
		const fx = fixture({ hits: {} });
		const [behind = ""] = trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		const code = path.join(fx.root, "manta");
		const elsewhere = path.join(fx.root, "elsewhere");
		execFileSync("git", ["clone", "-q", `${code}-origin.git`, elsewhere]);
		gitTrimmedIn(elsewhere, "config", "user.email", "t@t");
		gitTrimmedIn(elsewhere, "config", "user.name", "t");
		gitTrimmedIn(elsewhere, "config", "core.hooksPath", "/dev/null");
		const config = path.join(elsewhere, ".claude", "workflow-core.json");
		const declared = JSON.parse(fs.readFileSync(config, "utf8"));
		declared.sensitivePaths[0].globs = ["lib/secret.js", "lib/token.js"];
		fs.writeFileSync(config, JSON.stringify(declared));
		fs.writeFileSync(path.join(elsewhere, "lib", "token.js"), "landed\n");
		gitTrimmedIn(elsewhere, "add", "-A");
		gitTrimmedIn(elsewhere, "commit", "-qm", "landed by the lander");
		const landed = gitTrimmedIn(elsewhere, "rev-parse", "HEAD");
		gitTrimmedIn(elsewhere, "push", "-q", "origin", "HEAD:main");
		fs.writeFileSync(path.join(code, "lib", "secret.js"), "unpushed\n");
		gitTrimmedIn(code, "commit", "-qam", "unpushed, off main");
		const unpushed = gitTrimmedIn(code, "rev-parse", "HEAD");
		const r = run(fx);
		expect(r).toEqual({
			code: 0,
			stdout: "",
			stderr: `UNRECORDED: ${buildUnrecordedFault(landed)}\nUNRECORDED: ${buildUnrecordedFault(behind)}\n`,
		});
		expect(r.stderr).not.toContain(unpushed);
	});

	it("credits a record with the commits in its base..landed citing its ticket, not a neighbour's in that range nor a later citation (#3819)", () => {
		const fx = fixture({ hits: {} });
		const [
			base = "",
			cited = "",
			neighbour = "",
			passing = "",
			tip = "",
			later = "",
		] = trailerCheckout(fx, [
			{ file: "app/page.tsx" },
			{ file: "lib/secret.js", message: "first of the ticket (#9)" },
			{ file: "lib/secret.js", message: "a neighbour's (#91, mantahostels#9)" },
			{ file: "lib/secret.js", message: "second of the ticket\n\nFor #9." },
			{ file: "lib/secret.js", message: "the tip" },
			{ file: "lib/secret.js", message: "a later fix, after #9" },
		]);
		fx.setHits({
			"o/manta": [
				{
					number: 9,
					updated: "2026-11-05",
					comments: [
						TIER_LINE,
						`**Review findings:** base ${base}, reviewed ${"e".repeat(40)}, landed ${tip}, paths lib/secret.js`,
					],
				},
			],
		});
		const r = run(fx);
		expect(r.stderr).toBe(
			`UNRECORDED: ${buildUnrecordedFault(later)}\nUNRECORDED: ${buildUnrecordedFault(neighbour)}\n`,
		);
		expect(r.stderr).not.toContain(cited);
		expect(r.stderr).not.toContain(passing);
	});

	it("reports a commit an unparseable record names as landed once, by that record (#3819)", () => {
		const fx = fixture({ hits: {} });
		const [landed = ""] = trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		const line = `**Review findings:** base ${"b".repeat(9)}, reviewed ${"e".repeat(9)}, landed pending (${landed.slice(0, SHORT_SHA)} on \`landing\`), paths lib/secret.js`;
		fx.setHits({
			"o/manta": [
				{ number: 9, updated: "2026-11-05", comments: [TIER_LINE, line] },
			],
		});
		const r = run(fx);
		expect(r.stderr).toContain("UNPARSEABLE: o/manta#9");
		expect(r.stderr).not.toContain("UNRECORDED");
	});

	it("reports a record whose range git cannot read as unread, and its uncited-by-sha commit as unrecorded (#3819)", () => {
		const fx = fixture({ hits: {} });
		const [cited = "", tip = ""] = trailerCheckout(fx, [
			{ file: "lib/secret.js", message: "first of the ticket (#9)" },
			{ file: "app/page.tsx" },
		]);
		const base = "b".repeat(40);
		fx.setHits({
			"o/manta": [
				{
					number: 9,
					updated: "2026-11-05",
					comments: [
						TIER_LINE,
						`**Review findings:** base ${base}, reviewed ${"e".repeat(40)}, landed ${tip}, paths lib/secret.js`,
					],
				},
			],
		});
		const r = run(fx);
		expect(r.stderr).toMatch(
			new RegExp(
				`^UNREAD: o/manta#9: could not read its record's range ${base}\\.\\.${tip} in \\S+, so it covers only its landed sha — [^\\n]+\\n`,
			),
		);
		expect(r.stderr).toContain(`UNRECORDED: ${buildUnrecordedFault(cited)}`);
	});

	it("credits an escape naming a covered commit to the record covering it (#3832)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const [base = "", cited = "", tip = ""] = trailerCheckout(
			fx,
			TWO_COMMIT_TICKET,
		);
		fx.setHits({
			"o/manta": [buildMantaRecord(base, tip)],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		const r = run(fx);
		expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(readCountLine(fx)).toMatch(/^1 commits /);
		expect(fx.issueBody.body()).toContain(buildMantaRow(base, tip, 0, 1));
	});

	it("credits an escape once, to the record naming it as landed over a later one covering it (#3832)", () => {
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
						buildMantaFindings(base, cited),
						buildMantaFindings(base, tip),
					],
				},
			],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		expect(readCountLine(fx)).toMatch(/^1 commits /);
		expect(fx.issueBody.body()).toContain(buildMantaRow(base, cited, 0, 1));
	});

	it("reports an escape on a commit no counted record covers, past the range or of a lower tier, counting it on nothing (#3832)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const [base = "", cited = "", tip = "", after = ""] = trailerCheckout(fx, [
			...TWO_COMMIT_TICKET,
			{ file: "app/page.tsx", message: "after the tip, citing #9" },
		]);
		const fault = (s: string) =>
			`UNCOUNTED: o/manta: an **Escaped defect:** names ${s.slice(0, SHORT_SHA)}, which no counted record covers, so it counts on nothing until a record covers it or the line is edited in its comment\n`;
		fx.setHits({
			"o/manta": [buildMantaRecord(base, tip)],
			"o/fleet": [buildEscapeTicket(after)],
		});
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: fault(after) });
		expect(readCountLine(fx)).toMatch(/^0 commits /);
		fx.setHits({
			"o/manta": [buildMantaRecord(base, tip, [], STANDARD_TIER)],
			"o/fleet": [buildEscapeTicket(cited)],
		});
		expect(run(fx)).toEqual({
			code: 0,
			stdout: "",
			stderr: `${buildNoTierFault("o/manta#9", tip, "the tier standard")}\n${fault(cited)}`,
		});
		expect(readCountLine(fx)).toMatch(/^0 commits /);
	});

	it("reports nothing of an escape on this repo's own commit, which never counts (#3832)", () => {
		const fx = fixture({ hits: {} });
		const [own = ""] = trailerCheckout(fx, [{ file: "app/page.tsx" }]);
		const config = path.join(fx.root, "manta", ".claude", "workflow-core.json");
		fs.writeFileSync(
			config,
			fs.readFileSync(config, "utf8").replace('"o/manta"', `"${OWN}"`),
		);
		fx.setHits({ "o/fleet": [buildEscapeTicket(own)] });
		expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
	});

	it("refreshes where only this repo's own tracker is unread, its commits never being counted (#3832)", () => {
		const fx = fixture({
			hits: { "o/fleet": [buildTicket(1, [1, 2])] },
			issues: FILED,
			body: buildFiledBody(3),
		});
		trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		const code = path.join(fx.root, "manta");
		const config = path.join(code, ".claude", "workflow-core.json");
		fs.writeFileSync(
			config,
			fs.readFileSync(config, "utf8").replace('"o/manta"', `"${OWN}"`),
		);
		gitTrimmedIn(code, "remote", "set-url", "origin", `${fx.root}/gone.git`);
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(/^UNREAD: o\/wfc: /);
		expect(r.stderr).not.toContain("HELD");
		expect(readCountLine(fx)).toMatch(/^2 commits /);
	});

	it("gives a trailered commit citing a record whose range is unread no row of its own (#3832)", () => {
		const fx = fixture({ hits: {}, issues: FILED });
		const trailer = `escalated; areas=secrets; base=${"b".repeat(40)}; tree=${"1".repeat(40)}; paths=lib/secret.js`;
		const [, , tip = ""] = trailerCheckout(fx, [
			{ file: "app/page.tsx" },
			{ file: "lib/secret.js", message: "first of the ticket (#9)", trailer },
			{ file: "lib/secret.js", message: "the tip" },
		]);
		fx.setHits({
			"o/manta": [
				buildMantaRecord("b".repeat(40), tip, ["TICKETED: a leak (Standards)"]),
			],
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(/^UNREAD: o\/manta#9: could not read/);
		expect(readCountLine(fx)).toMatch(/^1 commits /);
	});

	it("reports an escape on a sha no record names and no checkout holds, once however often it is named (#3832)", () => {
		const gone = "f".repeat(40);
		const fx = fixture({
			hits: {
				"o/fleet": [buildEscapeTicket(gone), buildEscapeTicket(gone, 2)],
			},
		});
		const fault = `an **Escaped defect:** names ${gone.slice(0, SHORT_SHA)}, which no counted record names as landed and no checkout on this machine holds, so it counts on no record until a checkout holds it or the line is edited in its comment`;
		expect(run(fx)).toEqual({
			code: 0,
			stdout: "",
			stderr: `UNLOCATED: ${fault}\n`,
		});
	});

	it("reports an escape unread, not unlocated, where git finds no commit and then cannot read the checkout (#4050)", () => {
		const gone = "f".repeat(40);
		const fx = fixture({ hits: { "o/fleet": [buildEscapeTicket(gone)] } });
		trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		const seen = path.join(fx.root, "probe-seen");
		const stub = path.join(fx.root, "git-stub.sh");
		fs.writeFileSync(
			stub,
			`#!/bin/sh
case "$*" in
  *"${gone.slice(0, SHORT_SHA)}^{commit}"*) : >"${seen}"; exit 1 ;;
  "rev-parse --git-dir") [ -e "${seen}" ] && { rm -f "${seen}"; exit 128; } ;;
esac
exec ${execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()} "$@"
`,
			{ mode: 0o755 },
		);
		const r = run(fx, { WFC_GIT: stub });
		expect(r.stderr).toMatch(
			/^UNREAD: o\/manta: could not read escaped f+ in /m,
		);
		expect(r.stderr).not.toContain("UNLOCATED");
	});
});
