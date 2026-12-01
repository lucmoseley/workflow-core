// @vitest-environment node

import { expect, it } from "vitest";
import { labelAge, parseTimelineEvents } from "./label-age.js";

const NOW = Date.parse("2026-11-10T00:00:00Z");

it("reads the label's age from a clean timeline", () => {
	const events = parseTimelineEvents([
		{
			event: "labeled",
			label: { name: "parked" },
			actor: { login: "luc" },
			created_at: "2026-11-08T00:00:00Z",
		},
	]);
	expect(labelAge({ ok: true, events }, "parked", NOW)).toEqual({
		ageDays: 2,
		appliedAt: "2026-11-08T00:00:00Z",
		appliedBy: "luc",
	});
});

it("skips a committed event with no created_at and still reads the label's age (#6132), against reads the label's age from a clean timeline", () => {
	const events = parseTimelineEvents([
		{ event: "committed", sha: "abc", author: { date: "2026-11-09" } },
		{
			event: "labeled",
			label: { name: "parked" },
			actor: { login: "luc" },
			created_at: "2026-11-08T00:00:00Z",
		},
	]);
	expect(events).toHaveLength(1);
	expect(labelAge({ ok: true, events }, "parked", NOW)).toEqual({
		ageDays: 2,
		appliedAt: "2026-11-08T00:00:00Z",
		appliedBy: "luc",
	});
});

it("throws on a timeline row that is not an object, never reading one event fewer", () => {
	expect(() => parseTimelineEvents([null])).toThrow(
		"the issue's timeline: row 0 is not an object",
	);
});
