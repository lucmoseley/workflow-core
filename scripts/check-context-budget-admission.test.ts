// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	ADDED,
	baseline,
	claude,
	expectUnadmitted,
	gate,
	KEPT,
	LEDGER,
	ledger,
	setUpAdmissionRepo,
	stage,
} from "./lib/context-budget-admission-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

setUpAdmissionRepo();

describe("the admission gate at --against HEAD", () => {
	it("refuses an added pool rule that no ledger entry admits", () => {
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		claude(KEPT, ADDED);
		stage("CLAUDE.md");
		expectUnadmitted(gate(), 4, "Never push a branch.");
	});

	it("passes the same rule when the commit stages its entry", () => {
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		claude(KEPT, ADDED);
		ledger(
			{ headline: "Keep the tree on `main`." },
			{ headline: "Never push a branch." },
		);
		stage("CLAUDE.md", LEDGER);
		const r = gate();
		expect(r.json.added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("passes a reworded headline whose entry moved with it, and refuses one whose entry did not", () => {
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		claude("**Keep the shared tree on `main`.** It is shared.");
		stage("CLAUDE.md");
		expectUnadmitted(gate(), 3, "Keep the shared tree on `main`.");

		ledger({ headline: "Keep the shared tree on `main`." });
		stage(LEDGER);
		const r = gate();
		expect(r.json.added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("matches a headline's core command at any plugin root, seat or version, and still refuses a reworded one (#5140)", () => {
		const cache = "plugins/cache/workflow-core/workflow-core";
		const wait = (root: string) =>
			`Wait with \`node ${root}scripts/landing-status.js --wait\`.`;
		const rendered = wait(`/home/u/.claude/${cache}/2.3.0/`);
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		claude(KEPT, `**${rendered}** Then land.`);
		stage("CLAUDE.md");
		for (const root of [
			`/home/u/.claude2/${cache}/2.2.0/`,
			`${shellQuote("/home/u/my seat/plugins")}/`,
			`${shellQuote("/home/u/it's/plugins")}/`,
			"",
		]) {
			ledger(
				{ headline: "Keep the tree on `main`." },
				{ headline: wait(root) },
			);
			stage(LEDGER);
			const r = gate();
			expect(r.json.added, root).toEqual([]);
			expect(r.status, root).toBe(0);
		}

		ledger(
			{ headline: "Keep the tree on `main`." },
			{ headline: rendered.replace("Wait with", "Block on") },
		);
		stage(LEDGER);
		expectUnadmitted(gate(), 4, rendered);
	});

	it("passes a rule unadmitted at <rev> whose plugin root alone moved (#5140)", () => {
		const rule = (version: string) =>
			`**Wait with \`node /home/u/.claude/plugins/cache/workflow-core/workflow-core/${version}/scripts/landing-status.js --wait\`.** Then land.`;
		claude(KEPT, rule("2.2.0"));
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		claude(KEPT, rule("2.3.0"));
		stage("CLAUDE.md");
		const r = gate();
		expect(r.json.added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("needs nothing for a removed rule", () => {
		claude(KEPT, ADDED);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		claude(KEPT);
		stage("CLAUDE.md");
		const r = gate();
		expect(r.json.added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("refuses a staged ledger entry that routes by trigger and names no ticket", () => {
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		ledger({ headline: "Keep the tree on `main`.", route: "trigger" });
		stage(LEDGER);
		const r = gate();
		expect(r.status).not.toBe(0);
		expect(r.json.summary).toMatch(/routes by "trigger" and names no "ticket"/);
	});
});
