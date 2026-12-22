// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	fixture,
	LABEL,
	OVER,
	openIssue,
	prose,
	run,
	TITLE,
} from "./lib/doc-map-budget-testkit.ts";
import { BUDGET_WORDS } from "./report-doc-map-budget.js";

const UNDER = BUDGET_WORDS - 10_000;
const commas = (n: number) => n.toLocaleString("en-GB");
const mapDocWithEntries = (b1Words: number, b2Words: number) =>
	[
		"# Doc map",
		"",
		"v1.0 · 22 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"",
		"## Section B",
		"",
		prose(OVER),
		"",
		"### B1 · Alpha",
		"",
		"- **Owner:** x",
		"- **Settled at #1**",
		"",
		prose(b1Words),
		"",
		"### B2 · Beta",
		"",
		"- **Owner:** x",
		"",
		prose(b2Words),
		"",
		"## Section C — question routes",
		"",
		"padding words that must not be counted",
		"",
	].join("\n");

const mapDocWithExemptEntry = (
	b1Words: number,
	b2Words: number,
	ruling: number,
) =>
	[
		"# Doc map",
		"",
		"v1.0 · 22 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"",
		"## Section B",
		"",
		prose(OVER),
		"",
		"### B1 · Alpha",
		"",
		"- **Owner:** x",
		"",
		prose(b1Words),
		"",
		"### B2 · Beta",
		"",
		"- **Owner:** x",
		`- **Over cap by ruling (#${ruling}):** every claim here is load-bearing.`,
		"",
		prose(b2Words),
		"",
		"## Section C — question routes",
		"",
		"padding words that must not be counted",
		"",
	].join("\n");

const mapDocWithTwoExemptEntries = (
	b1Words: number,
	b2Words: number,
	ruling1: number,
	ruling2: number,
) =>
	[
		"# Doc map",
		"",
		"v1.0 · 22 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"",
		"## Section B",
		"",
		prose(OVER),
		"",
		"### B1 · Alpha",
		"",
		"- **Owner:** x",
		`- **Over cap by ruling (#${ruling1}):** every claim here is load-bearing.`,
		"",
		prose(b1Words),
		"",
		"### B2 · Beta",
		"",
		"- **Owner:** x",
		`- **Over cap by ruling (#${ruling2}):** every claim here is load-bearing.`,
		"",
		prose(b2Words),
		"",
		"## Section C — question routes",
		"",
		"padding words that must not be counted",
		"",
	].join("\n");

const mapDocWithMalformedMarker = (b1Words: number, b2Words: number) =>
	[
		"# Doc map",
		"",
		"v1.0 · 22 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"",
		"## Section B",
		"",
		prose(OVER),
		"",
		"### B1 · Alpha",
		"",
		"- **Owner:** x",
		"- Over cap by ruling (#1911): every claim here is load-bearing.",
		"",
		prose(b1Words),
		"",
		"### B2 · Beta",
		"",
		"- **Owner:** x",
		"",
		prose(b2Words),
		"",
		"## Section C — question routes",
		"",
		"padding words that must not be counted",
		"",
	].join("\n");

const mapDocWithTwoMalformedMarkers = (b1Words: number) =>
	[
		"# Doc map",
		"",
		"v1.0 · 22 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"",
		"## Section B",
		"",
		prose(OVER),
		"",
		"### B1 · Alpha",
		"",
		"- **Owner:** x",
		"- Over cap by ruling (#1911): every claim here is load-bearing.",
		"- Over cap by ruling (#1912): a second, contradicting attempt.",
		"",
		prose(b1Words),
		"",
		"## Section C — question routes",
		"",
		"padding words that must not be counted",
		"",
	].join("\n");

const USAGE = "usage: node report-doc-map-budget.js [<doc-map.md>] [--dry-run]";

const ghCalls = (fx: ReturnType<typeof fixture>): string =>
	fs.existsSync(fx.argvLog) ? fs.readFileSync(fx.argvLog, "utf8") : "";

describe("the scheduled §B budget reporter", () => {
	it("files nothing, and touches gh not at all, under budget", () => {
		const fx = fixture({ words: BUDGET_WORDS - 1, ghIssueList: [] });

		const { code, output } = run(fx);
		expect(code).toBe(0);
		expect(output).toContain(`${commas(BUDGET_WORDS - 1)} words`);
		expect(output).toContain("Under budget");
		expect(ghCalls(fx)).toBe("");
	});

	it("treats the budget itself as within it — the breach is over, not at", () => {
		const fx = fixture({ words: BUDGET_WORDS, ghIssueList: [] });

		expect(run(fx).output).toContain("Under budget");
		expect(ghCalls(fx)).toBe("");
	});

	it("files one issue on a breach when none is open, and still exits 0", () => {
		const fx = fixture({ words: BUDGET_WORDS + 1, ghIssueList: [] });

		const { code, output } = run(fx);
		expect(code).toBe(0);
		expect(output).toContain(`${commas(BUDGET_WORDS + 1)} words`);
		expect(output).toContain("Filed https://github.com/o/r/issues/999");
		expect(ghCalls(fx)).toContain(`issue create --title ${TITLE}`);
		expect(ghCalls(fx)).toContain(
			"--label documentation --label takes:wayfinder",
		);
	});

	it("creates under takes:implement when the queue holds an unexempted entry", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: [],
			mapText: mapDocWithEntries(400, 100),
		});

		expect(run(fx).code).toBe(0);
		expect(ghCalls(fx)).toContain(
			"--label documentation --label takes:implement",
		);
	});

	it("creates under takes:wayfinder when every over-cap entry is exempted by ruling", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: [],
			mapText: mapDocWithTwoExemptEntries(400, 380, 1911, 2285),
		});

		expect(run(fx).code).toBe(0);
		expect(ghCalls(fx)).toContain(
			"--label documentation --label takes:wayfinder",
		);
		expect(ghCalls(fx)).not.toContain("takes:human");
	});

	it("creates under takes:implement on a mixed queue — one unexempted entry is enough", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: [],
			mapText: mapDocWithExemptEntry(400, 380, 1911),
		});

		expect(run(fx).code).toBe(0);
		expect(ghCalls(fx)).toContain(
			"--label documentation --label takes:implement",
		);
	});

	it("moves an open issue's takes: label when the queue has emptied under it (lucmoseley/mantahostels#1079)", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:implement"),
			mapText: mapDocWithTwoExemptEntries(400, 380, 1911, 2285),
			existingBody: "stale body",
		});

		const { code, output } = run(fx);
		expect(code).toBe(0);
		expect(output).toContain("takes:implement → takes:wayfinder.");
		expect(ghCalls(fx)).toContain("issue edit 42 ");
		expect(ghCalls(fx)).toContain("--add-label takes:wayfinder");
		expect(ghCalls(fx)).toContain("--remove-label takes:implement");
	});

	it("moves it back when the queue refills", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:wayfinder"),
			mapText: mapDocWithEntries(400, 100),
			existingBody: "stale body",
		});

		expect(run(fx).output).toContain("takes:wayfinder → takes:implement.");
		expect(ghCalls(fx)).toContain("--add-label takes:implement");
		expect(ghCalls(fx)).toContain("--remove-label takes:wayfinder");
	});

	it("touches the label not at all when it is already right", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:implement"),
			mapText: mapDocWithEntries(400, 100),
			existingBody: "stale body",
		});

		expect(run(fx).output).not.toContain("takes:");
		expect(ghCalls(fx)).not.toContain("issue edit");
	});

	it("adds the label to an issue carrying no takes: value at all", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: [{ number: 42, title: TITLE, labels: ["documentation"] }],
			mapText: mapDocWithEntries(400, 100),
			existingBody: "stale body",
		});

		expect(run(fx).output).toContain("Labelled takes:implement.");
		expect(ghCalls(fx)).toContain("--add-label takes:implement");
		expect(ghCalls(fx)).not.toContain("--remove-label");
	});

	it("overwrites a hand-set third value rather than respecting it", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:triage"),
			mapText: mapDocWithEntries(400, 100),
			existingBody: "stale body",
		});

		expect(run(fx).output).toContain("takes:triage → takes:implement.");
	});

	it("strips a stray takes: value sitting alongside the right one", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: [
				{
					number: 42,
					title: TITLE,
					labels: ["documentation", "takes:implement", "takes:triage"],
				},
			],
			mapText: mapDocWithEntries(400, 100),
			existingBody: "stale body",
		});

		expect(run(fx).output).toContain("takes:triage → takes:implement.");
		expect(ghCalls(fx)).toContain("--remove-label takes:triage");
		expect(ghCalls(fx)).not.toContain("--remove-label takes:implement");
	});

	it("names every stale value when two must come off", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: [
				{
					number: 42,
					title: TITLE,
					labels: ["documentation", "takes:triage", "takes:human"],
				},
			],
			mapText: mapDocWithEntries(400, 100),
			existingBody: "stale body",
		});

		expect(run(fx).output).toContain(
			"takes:triage, takes:human → takes:implement.",
		);
		expect(ghCalls(fx)).toContain("--remove-label takes:triage");
		expect(ghCalls(fx)).toContain("--remove-label takes:human");
	});

	it("keeps the refresh line and exit 0 when the label edit fails", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:human"),
			mapText: mapDocWithEntries(400, 100),
			existingBody: "stale body",
			ghEditExitCode: 1,
		});

		const { code, output } = run(fx);
		expect(code).toBe(0);
		expect(output).toContain("Refreshed #42");
		expect(output).toContain("Could not set takes:implement");
	});

	it("leaves the label alone entirely while §B is under budget", () => {
		const fx = fixture({
			words: UNDER,
			ghIssueList: openIssue("takes:human"),
		});

		expect(run(fx).output).toContain("Under budget");
		expect(ghCalls(fx)).toBe("");
	});

	it("refreshes the open issue rather than filing a second", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
		});

		const { code, output } = run(fx);
		expect(code).toBe(0);
		expect(output).toContain("Refreshed #42");
		expect(ghCalls(fx)).not.toContain("issue create");
		expect(fx.issueBody.calls()).toEqual([
			expect.stringContaining("replace 42 --file"),
		]);
	});

	it("leaves the open issue alone on a second run over the same figure", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
		});

		expect(run(fx).output).toContain("Refreshed #42");
		expect(run(fx).output).toContain("#42 is open and current");
		expect(fx.issueBody.calls()).toHaveLength(1);
	});

	it("ignores an open issue of another title under the same label", () => {
		const fx = fixture({
			words: OVER,
			ghIssueList: [
				{
					number: 7,
					title: "Something else entirely",
					labels: [LABEL],
				},
			],
		});

		expect(run(fx).output).toContain("Filed ");
		expect(ghCalls(fx)).toContain("issue create");
	});

	it("--dry-run reports the breach and touches no issue", () => {
		const fx = fixture({ words: OVER, ghIssueList: [] });

		const { code, output } = run(fx, "--dry-run");
		expect(code).toBe(0);
		expect(output).toContain(`${commas(OVER)} words`);
		expect(output).toContain("no issue filed");
		expect(ghCalls(fx)).toBe("");
	});

	it("is BROKEN, not silently red, when gh refuses, saying it could not file or refresh the tracking issue", () => {
		const fx = fixture({ words: OVER, ghIssueList: [], ghRefuses: true });

		const { code, output } = run(fx);
		expect(code).toBe(2);
		expect(output).toContain("could not file or refresh the tracking issue");
	});

	it("refuses an unknown flag, naming it and the usage, rather than treating it as a live run", () => {
		const fx = fixture({ words: OVER, ghIssueList: [] });

		const { code, output } = run(fx, "--dryrun");
		expect(code).toBe(2);
		expect(output).toContain("unknown flag: --dryrun");
		expect(output).toContain(USAGE);
		expect(ghCalls(fx)).toBe("");
	});

	it("prints usage on --help and -h, exits 0, and calls gh not at all (#1062)", () => {
		for (const flag of ["--help", "-h"]) {
			const fx = fixture({ words: OVER, ghIssueList: [] });

			const { code, output } = run(fx, flag);
			expect(code).toBe(0);
			expect(output).toContain(USAGE);
			expect(ghCalls(fx)).toBe("");
		}
	});

	it("never reads -h as the map path, even where a file of that name exists", () => {
		const fx = fixture({ words: OVER, ghIssueList: [] });
		fs.copyFileSync(
			path.join(fx.root, "docs", "doc-map.md"),
			path.join(fx.root, "-h"),
		);

		const { code, output } = run(fx, "-h");
		expect(code).toBe(0);
		expect(output).toContain(USAGE);
		expect(ghCalls(fx)).toBe("");
	});

	it("answers --help before the module gate, so governance off still prints usage", () => {
		const fx = fixture({ words: OVER, ghIssueList: [] });
		vi.stubEnv("WFC_MODULES", "");

		const { code, output } = run(fx, "--help");
		expect(code).toBe(0);
		expect(output).toContain(USAGE);
		expect(output).not.toContain("SKIP");
	});

	it("refuses a second map path, naming it, exits non-zero, and calls gh not at all", () => {
		const fx = fixture({ words: OVER, ghIssueList: [] });

		const { code, output } = run(fx, "docs/doc-map.md", "docs/doc-map.md");
		expect(code).toBe(2);
		expect(output).toContain("unexpected argument: docs/doc-map.md");
		expect(ghCalls(fx)).toBe("");
	});

	it("is BROKEN, not under budget, when the map will not read, and calls gh not at all", () => {
		const fx = fixture({ words: OVER, ghIssueList: [] });
		fs.rmSync(path.join(fx.root, "docs", "doc-map.md"));

		const { code, output } = run(fx);
		expect(code).toBe(2);
		expect(output).toContain("cannot read doc map");
		expect(ghCalls(fx)).toBe("");
	});

	it("is BROKEN, not under budget, when the file carries no §B at all", () => {
		const fx = fixture({ words: OVER, ghIssueList: [] });
		fs.writeFileSync(
			path.join(fx.root, "docs", "doc-map.md"),
			"# Doc map\n\nv1.0 · 22 August 2026\n",
		);

		const { code, output } = run(fx);
		expect(code).toBe(2);
		expect(output).toContain('no "## Section B" heading');
		expect(ghCalls(fx)).toBe("");
	});

	it("lists over-cap entries in the filed body, largest excess first", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: mapDocWithEntries(310, 500),
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();
		const b2 = filedBody.indexOf(
			"§B2: 500 prose words, 200 over the 300-word cap",
		);
		const b1 = filedBody.indexOf(
			"§B1: 310 prose words, 10 over the 300-word cap",
		);
		expect(b2).toBeGreaterThan(-1);
		expect(b1).toBeGreaterThan(-1);
		expect(b2).toBeLessThan(b1);
	});

	it("names no over-cap entry once every entry is under cap", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: mapDocWithEntries(250, 299),
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();
		expect(filedBody).toContain(
			"None — every §B entry is at or under the 300-word prose cap.",
		);
	});

	it("splits an exempted over-cap entry into its own stanza (lucmoseley/mantahostels#2060)", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: mapDocWithExemptEntry(310, 500, 1911),
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();

		const drainQueue = filedBody
			.split("## Drain queue")[1]
			.split("## Exempted over cap by ruling")[0];
		const exemptedSection = filedBody.split(
			"## Exempted over cap by ruling",
		)[1];

		expect(drainQueue).toContain(
			"§B1: 310 prose words, 10 over the 300-word cap",
		);
		expect(drainQueue).not.toContain("§B2");
		expect(exemptedSection).toContain(
			"§B2: 511 prose words, 211 over the 300-word cap (#1911)",
		);
		expect(filedBody).toContain("## Exempted over cap by ruling (1)");
	});

	it("does not claim every entry is under cap when the only over-cap entries are exempted (lucmoseley/mantahostels#2060)", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: mapDocWithTwoExemptEntries(300, 500, 1911, 1912),
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();

		expect(filedBody).not.toContain(
			"None — every §B entry is at or under the 300-word prose cap.",
		);
		expect(filedBody).toContain(
			"None — every remaining over-cap entry is exempted by ruling (see below).",
		);
		expect(filedBody).toContain("## Exempted over cap by ruling (2)");
		const exemptedSection = filedBody.split(
			"## Exempted over cap by ruling",
		)[1];
		expect(exemptedSection).toContain(
			"§B1: 311 prose words, 11 over the 300-word cap (#1911)",
		);
		expect(exemptedSection).toContain(
			"§B2: 511 prose words, 211 over the 300-word cap (#1912)",
		);
	});

	it("annotates a drain-queue entry whose marker is malformed (lucmoseley/mantahostels#2269)", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: mapDocWithMalformedMarker(310, 320),
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();

		const drainQueue = filedBody.split("## Drain queue")[1];
		expect(drainQueue).toContain(
			"§B1: 321 prose words, 21 over the 300-word cap — carries a line that " +
				"does not parse as an exemption marker: " +
				"`- Over cap by ruling (#1911): every claim here is load-bearing.`",
		);
		expect(drainQueue).toContain(
			"§B2: 320 prose words, 20 over the 300-word cap",
		);
		expect(drainQueue).not.toContain(
			"§B2: 320 prose words, 20 over the 300-word cap — carries",
		);
	});

	it("names every near-miss line on an entry that carries more than one (lucmoseley/mantahostels#2269)", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: mapDocWithTwoMalformedMarkers(310),
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();
		const drainQueue = filedBody.split("## Drain queue")[1];

		expect(drainQueue).toContain(
			"`- Over cap by ruling (#1911): every claim here is load-bearing.`, " +
				"`- Over cap by ruling (#1912): a second, contradicting attempt.`",
		);
	});

	it("widens the inline-code fence when the near-miss line itself carries a backtick (lucmoseley/mantahostels#2269)", () => {
		const fx = fixture({
			words: 0,
			ghIssueList: openIssue("takes:human"),
			existingBody: "stale body",
			mapText: mapDocWithMalformedMarker(310, 320).replace(
				"- Over cap by ruling (#1911): every claim here is load-bearing.",
				"- Over cap by ruling (#1911): `load-bearing` in the strict sense.",
			),
		});

		const { code } = run(fx);
		expect(code).toBe(0);
		const filedBody = fx.issueBody.body();
		const drainQueue = filedBody.split("## Drain queue")[1];

		expect(drainQueue).toContain(
			"`` - Over cap by ruling (#1911): `load-bearing` in the strict sense. ``",
		);
	});
});
