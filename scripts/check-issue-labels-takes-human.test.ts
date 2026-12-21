// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLOSE, run, stubGh } from "./lib/issue-labels-testkit.ts";
import { TITLE as DRAIN_QUEUE_TITLE } from "./report-doc-map-budget.js";
import { TITLE as ROADMAP_CENSUS_TITLE } from "./report-roadmap-ceilings.js";

const OUTSIDE_BODY = `**Outside Claude Code:** email the hostel.${CLOSE}`;
const REPO_FILE_BODY =
	"**Outside Claude Code:** draw the flat/silhouette mark variant in Inkscape and save it into `docs/brand_assets/`.";
const ERRAND_BODY = `**Outside Claude Code:** pay for one month of Higgsfield Starter and one month of Midjourney Basic in the browser, and read three vendors' output-ownership clauses there.${CLOSE}`;

describe("a takes: contradicted by the issue's own kind", () => {
	it("flags takes:implement on a spec as CONTRADICTED, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 210, labels: ["kind:spec", "takes:implement"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.out).toContain("#210");
	});

	it("flags takes:to-spec on a spec, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 211, labels: ["kind:spec", "takes:to-spec"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#211");
	});

	it("leaves takes:to-tickets on a ticket alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 212, labels: ["kind:ticket", "takes:to-tickets"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("flags takes:human on a manual-finding as CONTRADICTED, naming the issue (mantahostels#2810, mantahostels#3146)", async () => {
		const r = await run(
			[],
			stubGh([{ number: 218, labels: ["manual-finding", "takes:human"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.out).toContain("#218");
		expect(r.out).toContain("manual-finding");
	});

	it("leaves a manual-finding on takes:implement alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 219, labels: ["manual-finding", "takes:implement"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves takes:human alone where nothing contradicts it", async () => {
		const r = await run(
			[],
			stubGh([{ number: 220, labels: ["takes:human"], body: OUTSIDE_BODY }]),
		);
		expect(r.status).toBe(0);
	});

	it("flags takes:children on a map while a step of its route is open, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 213, labels: ["wayfinder:map", "takes:children"] },
				{
					number: 214,
					parent: 213,
					labels: ["wayfinder:task", "takes:wayfinder"],
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#213");
		expect(r.out).toContain("wayfinder:map");
	});

	it("leaves takes:children on an exhausted map alone (#578)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 217, labels: ["wayfinder:map", "takes:children"] },
				{ number: 218, parent: 217, labels: ["kind:brief", "takes:to-spec"] },
				{ number: 219, parent: 217, labels: ["kind:spec", "takes:children"] },
				{
					number: 220,
					parent: 219,
					labels: ["kind:ticket", "takes:implement"],
				},
			]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.status).toBe(0);
	});

	it("leaves takes:children on a map whose only open child is a build alone (#7431)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 230, labels: ["wayfinder:map", "takes:children"] },
				{
					number: 231,
					parent: 230,
					labels: ["wayfinder:task", "kind:ticket", "takes:implement"],
				},
			]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.status).toBe(0);
	});

	it("flags takes:wayfinder on a map whose only open child is a build, as CONTRADICTED (#7431)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 232, labels: ["wayfinder:map", "takes:wayfinder"] },
				{
					number: 233,
					parent: 232,
					labels: ["wayfinder:task", "kind:ticket", "takes:implement"],
				},
			]),
		);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.out).toContain("#232");
		expect(r.status).toBe(1);
	});

	it("leaves takes:wayfinder on a map whose open children are a build and an unlabelled child alone (#7431)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 235, labels: ["wayfinder:map", "takes:wayfinder"] },
				{
					number: 236,
					parent: 235,
					labels: ["wayfinder:task", "kind:ticket", "takes:implement"],
				},
				{ number: 237, parent: 235, labels: ["takes:triage"] },
			]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.out).toContain("#237");
		expect(r.status).toBe(1);
	});

	it("leaves takes:wayfinder on a map with no open child alone, a map still to chart (#7431)", async () => {
		const r = await run(
			[],
			stubGh([{ number: 234, labels: ["wayfinder:map", "takes:wayfinder"] }]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.status).toBe(0);
	});

	it("still flags an exhausted-looking map whose open child is a nested map, as CONTRADICTED", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 221, labels: ["wayfinder:map", "takes:children"] },
				{
					number: 222,
					parent: 221,
					labels: ["wayfinder:map", "takes:wayfinder"],
				},
			]),
		);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.status).toBe(1);
	});

	it("leaves a map on takes:wayfinder alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 215, labels: ["wayfinder:map", "takes:wayfinder"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves a wayfinder:task taking /implement alone", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 216, labels: ["wayfinder:map"] },
				{
					number: 172,
					parent: 216,
					labels: ["wayfinder:task", "takes:implement"],
				},
			]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a takes:human body saying what finishes it (#983)", () => {
	const act = "**Outside Claude Code:** email the hostel.";

	it("flags one whose Outside line passes but which has no Close-when line, as NO-CLOSE-WHEN, naming the issue and the founder-deliverable rule", async () => {
		const r = await run(
			[],
			stubGh([{ number: 225, labels: ["takes:human"], body: act }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-CLOSE-WHEN");
		expect(r.out).toContain("#225");
		expect(r.out).toContain("(scripts/lib/rule-text.sh founder-deliverable)");
	});

	it("names the template at the plugin root in an install (#1248)", async () => {
		const plugin = fs.mkdtempSync(path.join(os.tmpdir(), "labels-plugin-"));
		try {
			const r = await run(
				[],
				stubGh([{ number: 225, labels: ["takes:human"], body: act }]),
				{ WFC_SCRIPT_ROOT: plugin },
			);
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				`(${plugin}/scripts/lib/rule-text.sh founder-deliverable)`,
			);
		} finally {
			fs.rmSync(plugin, { recursive: true, force: true });
		}
	});

	it("flags a bare marker with nothing after it, as NO-CLOSE-WHEN", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 226,
					labels: ["takes:human"],
					body: `${act}\n\n**Close when:**  \n`,
				},
			]),
		);
		expect(r.out).toContain("NO-CLOSE-WHEN");
	});

	it("reports an Outside-line fault alone, never both", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 227, labels: ["takes:human"], body: "Fill the gaps." },
			]),
		);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).not.toContain("NO-CLOSE-WHEN");
	});

	it("reports but gates nothing under --warn", async () => {
		const r = await run(
			["--warn"],
			stubGh([{ number: 228, labels: ["takes:human"], body: act }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("NO-CLOSE-WHEN");
	});

	it("leaves every other takes: value without the line alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 229, labels: ["takes:implement"], body: act }]),
		);
		expect(r.out).not.toContain("NO-CLOSE-WHEN");
	});
});

describe("a takes:human body naming its outside act", () => {
	it("flags one with no Outside Claude Code line as NO-OUTSIDE-ACT, naming the issue and offering the line to add (mantahostels#3181)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 221, labels: ["takes:human"], body: "Fill the gaps." },
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).toContain("#221");
		expect(r.out).toContain("add the line naming the act");
	});

	it("flags one with no body at all, as NO-OUTSIDE-ACT", async () => {
		const r = await run([], stubGh([{ number: 222, labels: ["takes:human"] }]));
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
	});

	it("flags a bare marker that names no act, as the create guard does", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 225,
					labels: ["takes:human"],
					body: "**Outside Claude Code:**  \nlater",
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#225");
	});

	it("leaves the line off any other takes: value alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 223, labels: ["takes:implement"], body: "x" }]),
		);
		expect(r.status).toBe(0);
	});

	it("flags the doc-map drain queue too, as NO-OUTSIDE-ACT, naming the issue (mantahostels#3555)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 224, title: DRAIN_QUEUE_TITLE, labels: ["takes:human"] },
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).toContain("#224");
	});

	it("flags the roadmap ceiling census too, as NO-OUTSIDE-ACT, naming the issue (mantahostels#3555)", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 226,
					title: ROADMAP_CENSUS_TITLE,
					labels: ["takes:human"],
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).toContain("#226");
	});
});

describe("a takes:human whose Outside line names a prohibition", () => {
	it("flags #131's original line as BARRED-NOT-IMPOSSIBLE, not NO-OUTSIDE-ACT, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 131,
					labels: ["takes:human"],
					body: "**Outside Claude Code:** Edit ~/.claude/statusline.sh, which sits outside this repository and no agent may write to.",
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("BARRED-NOT-IMPOSSIBLE");
		expect(r.out).toContain("#131");
		expect(r.out).not.toContain("NO-OUTSIDE-ACT");
	});

	it("names the way out in its fix line", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 131,
					labels: ["takes:human"],
					body: "**Outside Claude Code:** edit it, which no agent may write to.",
				},
			]),
		);
		expect(r.out).toContain("test -w");
		expect(r.out).toContain("takes:wayfinder");
		expect(r.out).toContain("takes:implement");
	});

	it.each([
		["a real act", "email the affiliate desk and ask for a partner key"],
		[
			"a location, not a bar",
			"sign up on the vendor site; the credentials live outside this repository",
		],
		[
			"a form's own rule",
			"submit the form; once submitted it may not be edited",
		],
		[
			"a counterparty's rule",
			"phone the bank and ask why the account is barred from transfers",
		],
	])("leaves %s alone", async (_, act) => {
		const r = await run(
			[],
			stubGh([
				{
					number: 242,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** ${act}.`,
				},
			]),
		);
		expect(r.out).not.toContain("BARRED-NOT-IMPOSSIBLE");
	});
});

describe("a takes:human whose outside act produces a repo file", () => {
	it("flags a tool and a repo path as REPO-FILE-ACT, not NO-OUTSIDE-ACT, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 240, labels: ["takes:human"], body: REPO_FILE_BODY }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("REPO-FILE-ACT");
		expect(r.out).toContain("#240");
		expect(r.out).not.toContain("NO-OUTSIDE-ACT");
	});

	it.each([
		["a backticked repo path alone", "edit `scripts/x.sh` by hand"],
		["a source filename alone", "redraw mark-final.svg at 2.85x"],
		["a file-producing tool alone", "lay the table out in a spreadsheet"],
		["a tool in lower case", "open it in figma"],
	])("flags %s as REPO-FILE-ACT", async (_, act) => {
		const r = await run(
			[],
			stubGh([
				{
					number: 241,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** ${act}.`,
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("REPO-FILE-ACT");
	});

	it.each([
		"in the Claude account settings for the `.claude` seat, pay to renew its 20x Max plan before it ends on 17 Sep 2026.",
		"submit the trade-licence renewal in the council portal as a sole trader, following the walkthrough above, with the founder's own ID details.",
		"email Bunkward from the founder's own mailbox, by the route recommended above, and log any reply here.",
		"send the supplier the written request for consent from the founder's own mailbox, once #85 has found a channel, and log the reply here.",
	])("leaves a real errand alone: %s", async (act) => {
		const r = await run(
			[],
			stubGh([
				{
					number: 245,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** ${act}${CLOSE}`,
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves paying in a browser alone — an errand", async () => {
		const r = await run(
			[],
			stubGh([{ number: 242, labels: ["takes:human"], body: ERRAND_BODY }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("REPO-FILE-ACT");
	});

	it("reads the Outside line only, never the rest of the body", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 243,
					labels: ["takes:human"],
					body: `${ERRAND_BODY}\n\nContext: the result lands in \`docs/research/x.md\` later.`,
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves the line off any other takes: value alone", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 244, labels: ["takes:implement"], body: REPO_FILE_BODY },
			]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a takes:human nobody has looked at", () => {
	const daysAgo = (n: number) =>
		new Date(Date.now() - n * 86_400_000).toISOString();

	it("warns, without gating, on one untouched for exactly 14 days as HUMAN-UNREVIEWED, offering a walk with the founder in chat as the way out", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 227,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(14),
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("HUMAN-UNREVIEWED");
		expect(r.out).toContain("untouched for 14 days");
		expect(r.out).toContain("a 403 names one permission");
		expect(r.out).toContain("walk it with the founder in chat");
	});

	it("stays silent on one touched 13 days ago", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 228,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(13),
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("HUMAN-UNREVIEWED");
	});

	it("leaves an old takes:implement alone", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 229, labels: ["takes:implement"], updated_at: daysAgo(40) },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("HUMAN-UNREVIEWED");
	});

	it("warns HUMAN-UNREVIEWED on the two script-set shapes too, naming both issues (mantahostels#3555)", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 230,
					title: DRAIN_QUEUE_TITLE,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(40),
				},
				{
					number: 231,
					title: ROADMAP_CENSUS_TITLE,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(40),
				},
			]),
		);
		expect(r.out).toContain("HUMAN-UNREVIEWED");
		expect(r.out).toContain("#230");
		expect(r.out).toContain("#231");
	});
});
