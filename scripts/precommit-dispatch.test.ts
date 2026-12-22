// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	ALL,
	armedBy,
	gateId,
	hook,
	LINE,
	SCRIPT,
} from "./lib/precommit-dispatch-testkit.ts";
import { type GateRow, HOOK } from "./lib/precommit-gate-testkit.ts";
import { GATES } from "./lib/precommit-gates.js";
import { escapeRe } from "./lib/regex-group.mts";

describe("the hook's dispatcher line", () => {
	it("is in .husky/pre-commit, once", () => {
		expect(
			HOOK.split("\n").filter((l) => l.trim().replace(/\s+#.*$/, "") === LINE),
		).toHaveLength(1);
	});

	const callsOfRow = (row: GateRow, text: string) => {
		const call = new RegExp(
			`${escapeRe([row.script, ...row.args].join(" "))}(?![\\w./-]|\\s+[^\\s|&;<>)\\\\])`,
		);
		return text
			.split("\n")
			.filter((l) => !l.trimStart().startsWith("#") && call.test(l));
	};

	it("is the hook's only caller of a row's check", () => {
		for (const g of GATES) expect(callsOfRow(g, HOOK), g.id).toEqual([]);
	});

	it("finds a row's own call however it ends, and not another mode", () => {
		const margin = GATES.find((g) => g.id === "injector-margin");
		const skills = GATES.find(
			(g) => g.script === "scripts/check-vendored-skills.js",
		);
		if (!margin || !skills) throw new Error("a row this case reads is gone");
		const at = (tail: string) =>
			callsOfRow(
				margin,
				`node scripts/check-injector-margin.js --index${tail}`,
			);
		for (const tail of [
			' || exit "$?"',
			" && :",
			" | cat",
			" >log",
			")",
			" \\",
			"",
		])
			expect(at(tail), tail).toHaveLength(1);
		expect(at(" --json")).toEqual([]);
		expect(at("x")).toEqual([]);
		expect(
			callsOfRow(
				skills,
				`'node scripts/check-vendored-skills.js --covered "$sg_dir"' ""`,
			),
		).toEqual([]);
		expect(
			callsOfRow(margin, "# node scripts/check-injector-margin.js --index"),
		).toEqual([]);
	});

	it("exits 0 where every armed row passes, loading them in registry order, and prints one timing line per armed row only where WFC_ROW_TIMING=1", () => {
		const off = hook(SCRIPT);
		expect(off.code).toBe(0);
		expect(ALL.length).toBeGreaterThan(3);
		expect(off.loaded).toEqual(ALL);
		expect(off.err).not.toMatch(/pre-commit: timing /);
		const timing = /^pre-commit: timing (\S+) — load \d+ ms, run \d+ ms$/gm;
		const on = hook(SCRIPT, { env: { WFC_ROW_TIMING: "1" } });
		expect(on.code).toBe(0);
		expect([...on.err.matchAll(timing)].map((m) => m[1])).toEqual(
			GATES.filter((g) => ALL.includes(gateId(g.script))).map((g) => g.id),
		);
	});

	it("loads only the always rows where no path arms one", () => {
		const r = hook({ "lib/page.tsx": "x\n" });
		expect(r.code).toBe(0);
		expect(r.loaded).toEqual(
			armedBy("lib/page.tsx", ["every", "merge", "batch", "none"]),
		);
		expect(r.loaded.length).toBeGreaterThan(0);
	});

	it("arms a computed row on the pool the host config declares", () => {
		const pooled = GATES.filter(
			(g) => "computed" in g.arm && g.arm.computed === "always-loaded-pool",
		).map((g) => gateId(g.script));
		const r = hook(
			{ "STYLE.md": "x\n" },
			{ config: { alwaysLoaded: ["STYLE.md"] } },
		);
		expect(pooled.length).toBeGreaterThan(0);
		expect(r.code).toBe(0);
		expect(r.loaded.toSorted()).toEqual(
			[
				...armedBy("STYLE.md", ["every", "merge", "batch", "none"]),
				...pooled,
			].toSorted(),
		);
	});
});
