// @vitest-environment node

import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { limbOf, RESEARCH_LADDER_PREFIX } from "./lib/priced-options-limbs.js";
import { LADDER } from "./lib/priced-options-testkit.ts";
import { escapeRe } from "./lib/regex-group.mts";
import {
	append,
	bash,
	CLEAR_ROUND,
	CLOSE_ROUND,
	closeLog,
	counter,
	QUALIFYING,
	RUNG,
	type Rung,
	refuseOnce,
	seed,
	stop,
} from "./lib/research-ladder-testkit.ts";

describe("which rungs are missing", () => {
	const rungs: Rung[] = ["rulings", "web", "subagent"];
	const tried = [
		[],
		["rulings"],
		["web"],
		["subagent"],
		["rulings", "web"],
		["rulings", "subagent"],
		["web", "subagent"],
	] as Rung[][];

	it.each(tried.map((t) => [t.join("+") || "none", t]))(
		"refuses a still-close re-send with %s tried, naming only the rest",
		(_name, t) => {
			refuseOnce();
			append(...(t as Rung[]).map((r) => QUALIFYING[r]));
			const reason = stop(CLOSE_ROUND);
			expect(reason).toContain(LADDER);
			for (const r of rungs)
				if ((t as Rung[]).includes(r)) expect(reason).not.toContain(RUNG[r]);
				else expect(reason).toContain(RUNG[r]);
		},
	);

	it("passes a still-close re-send once every rung shows a call", () => {
		refuseOnce();
		append(QUALIFYING.rulings, QUALIFYING.web, QUALIFYING.subagent);
		expect(stop(CLOSE_ROUND)).toBe("");
	});

	it("counts no call made before the first refusal", () => {
		const stampedEarly = (line: string) => {
			const rec = JSON.parse(line);
			rec.timestamp = "2026-09-27T10:00:30Z";
			return JSON.stringify(rec);
		};
		append(
			stampedEarly(QUALIFYING.rulings),
			stampedEarly(QUALIFYING.web),
			stampedEarly(QUALIFYING.subagent),
		);
		refuseOnce();
		expect(stop(CLOSE_ROUND)).toContain(LADDER);
	});

	it("gives the method in order, the budgets, the subagent prompt and the delegated line", () => {
		refuseOnce();
		const reason = stop(CLOSE_ROUND);
		const pos = (s: string) => reason.indexOf(s);
		expect(pos(RUNG.rulings)).toBeLessThan(pos(RUNG.web));
		expect(pos(RUNG.web)).toBeLessThan(pos(RUNG.subagent));
		expect(reason).toContain("`acme/core`, `acme/inherited`");
		expect(reason).toContain("Up to 5 calls");
		expect(reason).toContain("Up to 10 calls");
		expect(reason).toContain("at most 15 tool calls");
		expect(reason).toContain(
			"find the single fact that makes the runner-up win, and cite the tool result",
		);
		expect(reason.trimEnd()).toMatch(
			new RegExp(
				`record it with \`node ${escapeRe(coreFile("scripts/record-delegated-decision.js"))} <n> …\`, its rungs and what each found\\.$`,
			),
		);
	});
});

describe("re-sends the ladder does not judge", () => {
	it("passes a re-send no longer close, with no rung tried", () => {
		refuseOnce();
		append(bash("ls"));
		expect(stop(CLEAR_ROUND)).toBe("");
		expect(counter(RESEARCH_LADDER_PREFIX)).toBe(0);
	});
});

describe("a low-top question re-sent (#2328)", () => {
	const lowTop = (figures: [number, number, number]) =>
		"❓ **Q1** — Which?\n\nRelation: rivals for one slot\n\n" +
		figures
			.map(
				(f, i) =>
					`(${"ABC"[i]}) option ${"ABC"[i]}\nConfidence: ${f}% (${f - 5}% - ${f + 5}%). why`,
			)
			.join("\n\n") +
		"\n\n➡ (A).";
	const lowTopRound = lowTop([65, 25, 10]);
	const refuseLowTop = () =>
		expect(stop(lowTopRound)).toContain("so none is likely right");

	it("holds a re-send still at 65 or less on its missing rungs, naming them", () => {
		refuseLowTop();
		append(QUALIFYING.web);
		const reason = stop(lowTop([63, 27, 10]));
		expect(reason).toContain(LADDER);
		expect(reason).toContain("Q1: still caught");
		expect(reason).toContain(RUNG.rulings);
		expect(reason).toContain(RUNG.subagent);
		expect(reason).not.toContain(RUNG.web);
		expect(closeLog().at(-1)).toMatchObject({
			kind: "refused-ladder",
			missing: ["rulings", "subagent"],
		});
	});

	it("passes a re-send lifted to 70 and not close, with no rung tried", () => {
		refuseLowTop();
		append(bash("ls"));
		expect(stop(lowTop([70, 20, 10]))).toBe("");
		expect(counter(RESEARCH_LADDER_PREFIX)).toBe(0);
		expect(closeLog().at(-1)).toMatchObject({
			kind: "passed-after-refusal",
			stillClose: false,
		});
	});

	it("refuses a re-price with no tool call since the refusal", () => {
		refuseLowTop();
		const reason = stop(lowTop([70, 20, 10]));
		expect(reason).toContain(
			"re-priced from (A) 65% (60% - 70%), (B) 25% (20% - 30%), (C) 10% (5% - 15%)",
		);
		expect(reason).not.toContain(LADDER);
		expect(closeLog().at(-1)).toMatchObject({ kind: "refused-reprice" });
	});

	it("logs stillClose true on a laddered re-send the low-top test alone still catches", () => {
		refuseLowTop();
		append(QUALIFYING.rulings, QUALIFYING.web, QUALIFYING.subagent);
		expect(stop(lowTopRound)).toBe("");
		expect(closeLog().at(-1)).toMatchObject({
			kind: "passed-after-refusal",
			stillClose: true,
		});
		expect(closeLog().at(-1)).not.toHaveProperty("missing");
	});
});

describe("its cap", () => {
	it("refuses three times, then lets the re-send through, logged with its rungs missing", () => {
		refuseOnce();
		append(QUALIFYING.web);
		for (let i = 0; i < 3; i++) expect(stop(CLOSE_ROUND)).toContain(LADDER);
		expect(counter(RESEARCH_LADDER_PREFIX)).toBe(
			limbOf(RESEARCH_LADDER_PREFIX).cap,
		);
		expect(stop(CLOSE_ROUND)).toBe("");
		const kinds = closeLog().map((e) => e.kind);
		expect(kinds).toEqual([
			"refused",
			"refused-ladder",
			"refused-ladder",
			"refused-ladder",
			"passed-after-refusal",
		]);
		expect(closeLog().at(1)).toMatchObject({
			missing: ["rulings", "subagent"],
			slot: 1,
		});
		expect(closeLog().at(-1)).toMatchObject({
			round: "1",
			stillClose: true,
			missing: ["rulings", "subagent"],
		});
	});

	it("says on its last refusal that it will not refuse the re-send", () => {
		refuseOnce();
		seed(RESEARCH_LADDER_PREFIX, limbOf(RESEARCH_LADDER_PREFIX).cap - 1);
		expect(stop(CLOSE_ROUND)).toContain(
			"This is this check's last refusal this session",
		);
	});

	it("logs a laddered pass with no rungs missing", () => {
		refuseOnce();
		append(QUALIFYING.rulings, QUALIFYING.web, QUALIFYING.subagent);
		expect(stop(CLOSE_ROUND)).toBe("");
		expect(closeLog().at(-1)).not.toHaveProperty("missing");
	});
});
