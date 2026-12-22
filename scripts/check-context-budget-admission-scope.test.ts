// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	ADDED,
	baseline,
	CONFIG,
	claude,
	config,
	dir,
	expectUnadmitted,
	gate,
	KEPT,
	LEDGER,
	ledger,
	SCRIPT,
	setUpAdmissionRepo,
	spawnGate,
	stage,
	write,
} from "./lib/context-budget-admission-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

setUpAdmissionRepo();

function report() {
	const r = spawnGate();
	return { status: r.status, text: r.stdout + r.stderr };
}

describe("the admission gate at --against HEAD", () => {
	it("passes everything with the switch off, and with it absent", () => {
		claude(KEPT);
		baseline();
		claude(KEPT, ADDED);
		config(false);
		stage("CLAUDE.md", CONFIG);
		expect(gate().status).toBe(0);
		config(undefined);
		stage(CONFIG);
		expect(gate().status).toBe(0);
	});

	it("reads the switch from the measured trees, never the live config (#6237)", () => {
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		claude(KEPT, ADDED);
		stage("CLAUDE.md");
		config(false);
		expectUnadmitted(gate(), 4, "Never push a branch.");
	});

	it("passes over a rule the pool held before the ledger did, without reporting it inherited", () => {
		claude(KEPT, ADDED);
		baseline();
		claude(KEPT, `${ADDED} Reworded body.`);
		stage("CLAUDE.md");
		const r = gate();
		expect(r.status).toBe(0);
		expect(r.json.inherited).toEqual([]);
		expect(report().text).not.toContain("INHERITED-FAULT");
	});

	it("refuses an added bold-led paragraph that no ledger entry admits, and passes it with its entry", () => {
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		write(
			"CLAUDE.md",
			"# Fixture\n\n- " +
				KEPT +
				"\n\n**Never push a branch.** Land on `main`.\n",
		);
		stage("CLAUDE.md");
		expectUnadmitted(gate(), 5, "Never push a branch.");

		ledger(
			{ headline: "Keep the tree on `main`." },
			{ headline: "Never push a branch." },
		);
		stage(LEDGER);
		expect(gate().status).toBe(0);
	});

	it("counts no bold line that opens no top-level paragraph: one continuing a paragraph or an item, indented, fenced, or in an HTML comment", () => {
		claude(KEPT);
		ledger({ headline: "Keep the tree on `main`." });
		baseline();
		write(
			"CLAUDE.md",
			[
				"# Fixture",
				"",
				`- ${KEPT}`,
				"**Lazy continuation.** Joins the item.",
				"",
				"A plain paragraph.",
				"**Mid-paragraph.** Not a rule.",
				"",
				"  **Indented.** Not top level.",
				"",
				"```",
				"**Fenced.** Not a rule.",
				"```",
				"",
				"<!--",
				"**Commented.** Not a rule.",
				"-->",
				"<!-- one line -->",
				"",
			].join("\n"),
		);
		stage("CLAUDE.md");
		const r = gate();
		expect(r.json.added).toEqual([]);
		expect(r.status).toBe(0);
	});

	it("looks the ticket states up on the index side alone, so an --against run makes one GraphQL call", () => {
		const calls = path.join(dir, "gh-calls");
		vi.stubEnv(
			"WFC_GH",
			stubGhScript(
				dir,
				`#!/bin/sh\necho x >> ${shellQuote(calls)}\necho '{"data":{"repository":{"i2013":{"state":"CLOSED"}}}}'\n`,
			).gh,
		);
		claude(KEPT);
		ledger({
			headline: "Keep the tree on `main`.",
			route: "trigger",
			ticket: 2013,
		});
		baseline();
		claude(KEPT, ADDED);
		ledger(
			{ headline: "Keep the tree on `main`.", route: "trigger", ticket: 2013 },
			{ headline: "Never push a branch." },
		);
		stage("CLAUDE.md", LEDGER);
		const r = report();
		expect(r.status).toBe(0);
		expect(fs.readFileSync(calls, "utf8")).toBe("x\n");
		expect(r.text).toContain(
			'#2013 closed, its rule still in CLAUDE.md: "Keep the tree on `main`."',
		);
		expect(r.text).not.toContain("NEW-NOTE");
	});

	it("prints the rule count, and reports a trigger entry whose ticket has closed while its rule is still in the pool, never refusing on it", () => {
		vi.stubEnv(
			"WFC_GH",
			stubGhScript(
				dir,
				`#!/bin/sh\necho '{"data":{"repository":{"i2013":{"state":"CLOSED"},"i2015":{"state":"OPEN"}}}}'\n`,
			).gh,
		);
		claude(KEPT, ADDED);
		ledger(
			{ headline: "Keep the tree on `main`.", route: "trigger", ticket: 2013 },
			{ headline: "Never push a branch.", route: "trigger", ticket: 2015 },
		);
		baseline();
		claude(KEPT, `${ADDED} Reworded body.`);
		stage("CLAUDE.md");
		const r = report();
		expect(r.status).toBe(0);
		expect(r.text).toMatch(
			/POOL RULES — 2 top-level list items and bold-led paragraphs, rule or not/,
		);
		expect(r.text).toContain(
			'#2013 closed, its rule still in CLAUDE.md: "Keep the tree on `main`."',
		);
		expect(r.text).not.toContain("#2015 closed");

		const plain = runInProcess(SCRIPT, ["--root", dir, "--json"], {
			env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
		});
		const closed = JSON.parse(plain.stdout).findings.filter(
			(f: { tag: string }) => f.tag === "CLOSED-TRIGGER",
		);
		expect(closed).toEqual([
			expect.objectContaining({
				severity: "WARN",
				message: expect.stringMatching(/^#2013 has closed/),
			}),
		]);
	});
});
