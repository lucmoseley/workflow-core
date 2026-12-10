// @vitest-environment node
import { describe, expect, it } from "vitest";
import cases from "./fixtures/window-cases.json" with { type: "json" };
import { inWindow, parseWindow } from "./window-arg.js";

const iso = (t: number | null) =>
	t === null ? null : new Date(t).toISOString();

describe("parseWindow over the shared case table (#7554)", () => {
	it.each(cases)("$name", (row) => {
		const got = parseWindow({
			since: row.since,
			until: row.until,
			now: Date.parse(row.now),
			defaultSince: row.default,
		});
		const e = row.expect as Record<string, unknown>;
		if ("refusal" in e) {
			expect(got).toBe(e.refusal);
			return;
		}
		if (typeof got === "string") throw new Error(got);
		expect({
			since: iso(got.since),
			until: iso(got.until),
			label: got.label,
		}).toEqual({ since: e.since, until: e.until, label: e.label });
		const holds = (e.holds ?? {}) as Record<string, boolean>;
		for (const [t, held] of Object.entries(holds))
			expect(inWindow(got, Date.parse(t)), t).toBe(held);
	});

	it("throws on a default that is not an accepted form", () => {
		expect(() => parseWindow({ now: 0, defaultSince: "7" })).toThrow(
			"default since is not an accepted form: 7",
		);
	});
});
