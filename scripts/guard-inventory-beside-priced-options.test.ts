// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildIssue,
	claim,
	dir,
	gh,
	ITEM,
	NOTHING,
	PRICED,
	RESULT,
	run,
	serve,
	sid,
} from "./lib/guard-inventory-testkit.ts";
import { INVENTORY } from "./lib/inventory-format.js";
import { NEEDS_INPUT, POSTED, ROUND } from "./lib/round-ending-fixture.ts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";

describe("beside guard-priced-options.js, unchanged (#913 Q7)", () => {
	const priced = (message: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid,
			message,
			job: true,
			env: { WFC_GH: gh },
		});

	it("passes a `result:` ending carrying the block and its tail", () => {
		expect(priced(RESULT.replace(/\nresult: .*$/, ""))).toContain(
			"neither status marker",
		);
		expect(priced(RESULT)).toBe("");
	});

	it("passes a `result:` ending that quotes an approval phrase, and refuses it without its block (#8426)", () => {
		const quoting = `He asked: "Anything you want me to manually check?"\n\n${NOTHING}`;
		expect(priced(quoting)).toBe("");
		expect(run(quoting)).toBe("");
		expect(run(quoting.replace("waits on you: nothing\n\n", ""))).toContain(
			"carries no `waits on you:` block",
		);
	});

	it("passes a `needs input:` ending: round, then block, then status line with tail", () => {
		expect(priced(NEEDS_INPUT)).toBe("");
	});
});

describe("the status line each guard teaches, read by the other (#2374)", () => {
	const priced = (message: string, tag: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid: `${sid}-${tag}`,
			message,
			job: true,
			env: { WFC_GH: gh },
		});
	const fill = (line: string) =>
		line.replace(/<[^>]*>/g, "which parser ships first").replace("#N", "#31");
	const taught = (reason: string, marker: string) =>
		[
			...reason.matchAll(
				new RegExp(`(?:^|\`)(${marker}[^\`\n]*<[^\`\n]*)`, "gm"),
			),
		].map((m) => fill(m[1] ?? ""));
	const withLine = (message: string, line: string) =>
		message.replace(/\n[^\n]*$/, `\n${line}`);

	it("guard-inventory.js passes every `needs input:` line guard-priced-options.js teaches", () => {
		const lines = [
			...taught(
				priced("Done.\n\nneeds input: which parser", "prose"),
				"needs input:",
			),
			...taught(
				priced(`${ROUND}\n\nneeds input: which parser\n\nThen more.`, "below"),
				"needs input:",
			),
			...taught(priced("Done.", "none"), "needs input:"),
			...taught(priced("Done.\n\nneeds input:", "empty"), "needs input:"),
		];
		expect(lines.some((l) => l.includes("Q1 above"))).toBe(true);
		expect(lines.length).toBeGreaterThanOrEqual(5);
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31);
		for (const line of lines) expect(run(withLine(NEEDS_INPUT, line))).toBe("");
	});

	it("guard-inventory.js passes every `result:` line guard-priced-options.js teaches", () => {
		const lines = [
			...taught(priced("Done.", "none"), "result:"),
			...taught(priced("Done.\n\nresult:", "empty"), "result:"),
		];
		expect(lines).toHaveLength(2);
		for (const line of lines) expect(run(withLine(NOTHING, line))).toBe("");
	});

	it("guard-priced-options.js passes a status line written to guard-inventory.js's tail", () => {
		const reason = run(`${ITEM}\n\nneeds input: which parser ships first`);
		expect(reason).toContain(INVENTORY.statusTail);
		const needs = `needs input: which parser ships first ${INVENTORY.refsTail.replace("#N", "#31")}`;
		expect(priced(withLine(NEEDS_INPUT, needs), "needs")).toBe("");
		expect(
			priced(
				withLine(
					NOTHING,
					`result: shipped the parser ${INVENTORY.nothingTail}`,
				),
				"result",
			),
		).toBe("");
	});
});
