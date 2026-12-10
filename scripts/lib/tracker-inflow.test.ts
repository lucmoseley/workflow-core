// @vitest-environment node

import { describe, expect, it } from "vitest";
import { type InflowPorts, inflowOutcome } from "./tracker-inflow.mts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const NOW = Date.parse("2026-12-10T12:00:00Z");

function ports(
	day: number,
	trailing: number,
	closedAt: number | null = null,
): InflowPorts & { filed: string[] } {
	const filed: string[] = [];
	return {
		repo: "o/r",
		filed,
		count: (q) =>
			q.includes(`created:${new Date(NOW - DAY_MS).toISOString().slice(0, 19)}`)
				? day
				: trailing,
		listCreated: () => [],
		lastClosedAt: () => closedAt,
		fileOrRefresh: (body) => {
			filed.push(body);
			return "Filed.";
		},
	};
}

describe("inflowOutcome", () => {
	it("files nothing under the floor, even at a high multiple", () => {
		const p = ports(99, 14 * 10);
		const out = inflowOutcome(p, NOW, false);
		expect(out).toContain("9.9 ×. Not tripped");
		expect(out).toMatch(/Nothing filed\.$/);
		expect(p.filed).toEqual([]);
	});

	it("files nothing over the floor but under the multiple", () => {
		const p = ports(240, 14 * 100);
		expect(inflowOutcome(p, NOW, false)).toContain("2.4 ×. Not tripped");
		expect(p.filed).toEqual([]);
	});

	it("trips at the floor with no trailing issues", () => {
		const p = ports(100, 0);
		expect(inflowOutcome(p, NOW, false)).toContain(
			"no trailing issues, so no multiple. Tripped",
		);
		expect(p.filed).toHaveLength(1);
	});

	it("trips at exactly 2.5 × the trailing mean", () => {
		const p = ports(250, 14 * 100);
		expect(inflowOutcome(p, NOW, false)).toContain("2.5 ×. Tripped");
	});

	it("does not re-file on a window that started before the close", () => {
		const p = ports(300, 14 * 50, NOW - 2 * HOUR_MS);
		expect(inflowOutcome(p, NOW, false)).toContain("inside this window");
		expect(p.filed).toEqual([]);
	});

	it("files afresh once the window starts after the close", () => {
		const p = ports(300, 14 * 50, NOW - DAY_MS - HOUR_MS);
		inflowOutcome(p, NOW, false);
		expect(p.filed).toHaveLength(1);
	});

	it("says when the search listed fewer issues than it counted", () => {
		const p = ports(300, 14 * 50);
		inflowOutcome(p, NOW, false);
		expect(p.filed[0]).toContain(
			"The tables below count the 0 issue(s) the search would list, of the 300 created.",
		);
	});

	it("runs a finishing pass over the body, as an adopter's citation qualifier", () => {
		const p = ports(300, 14 * 50);
		inflowOutcome(p, NOW, false, (b) => `${b}\nqualified`);
		expect(p.filed[0]).toMatch(/qualified$/);
	});

	it("prints the would-be body on a dry-run trip, filing nothing", () => {
		const p = ports(300, 14 * 50);
		const out = inflowOutcome(p, NOW, true);
		expect(out).toContain("## Last 24 h by origin label");
		expect(out).toMatch(/Dry run; nothing filed\.$/);
		expect(p.filed).toEqual([]);
	});
});
