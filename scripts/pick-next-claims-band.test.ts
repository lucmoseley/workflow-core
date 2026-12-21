// @vitest-environment node
import { describe, expect, it } from "vitest";
import { installPickNextHarness, kit, run } from "./lib/pick-next-testkit.ts";
import { present } from "./lib/present-testkit.ts";

import { read as readSelectionMarker } from "./lib/selection-marker.js";

installPickNextHarness();

describe("the band no command opens — §5's third accounting term (mantahostels#1626)", () => {
	const block = (out: string) =>
		out.split("RUN SUMMARY")[1]?.split("\nAdvisory only")[0] ?? "";

	it("prints the row at zero, so the term is never read as unowed", async () => {
		const r = await run({
			issues: [{ number: 1, labels: ["takes:implement"] }],
		});
		expect(block(r.out)).toMatch(/no command +0/);
	});

	it("counts nothing for a takes:human issue an open blocker excluded", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["takes:implement"] },
				{ number: 2, labels: ["takes:human"] },
			],
			deps: { 2: [{ number: 9, state: "open" }] },
		});
		expect(r.out).toMatch(/#2\s+\S*\s*blocked by #9/);
		expect(block(r.out)).toMatch(/frontier +1/);
		expect(block(r.out)).toMatch(/no command +0/);
	});

	it("names no rotted container where the band is takes:human alone", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["takes:implement"] },
				{ number: 2, labels: ["takes:human"] },
			],
		});
		expect(block(r.out)).not.toMatch(/rotted containers/);
	});

	it("counts the whole frontier, never the --limit slice", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, labels: ["takes:implement"] },
					{ number: 2, labels: ["takes:human"] },
					{ number: 3, labels: ["takes:human"] },
				],
			},
			["--limit", "1"],
		);
		expect(block(r.out)).toMatch(/no command +2/);
	});

	it("joins several rotted containers, which is the measured case", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["takes:implement"] },
				{ number: 2, labels: ["takes:children"] },
				{ number: 3, labels: ["takes:children"] },
				{ number: 4, labels: ["takes:children"] },
			],
		});
		expect(block(r.out)).toMatch(/no command +3/);
		expect(block(r.out)).toMatch(/rotted containers: #2, #3, #4/);
	});

	it("prints the row under --no-log, which mints no marker", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, labels: ["takes:implement"] },
					{ number: 2, labels: ["takes:human"] },
				],
			},
			["--no-log"],
		);
		expect(block(r.out)).toMatch(/no command +1/);
	});

	it("carries the count and the rotted numbers in --json", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, labels: ["takes:implement"] },
					{ number: 2, labels: ["takes:human"] },
					{ number: 3, labels: ["takes:children"] },
				],
			},
			["--json"],
		);
		expect(r.json().summary.noCommand).toBe(2);
		expect(r.json().summary.rottedContainers).toEqual([3]);
	});

	it("records the count on the marker the guard pins against", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, labels: ["takes:implement"] },
					{ number: 2, labels: ["takes:human"] },
				],
			},
			[],
			{ ownRepo: true },
		);
		expect(r.status).toBe(0);
		expect(
			readSelectionMarker(present(kit.repoRoot), kit.oracleSelfId)?.noCommand,
		).toBe(1);
	});
});
