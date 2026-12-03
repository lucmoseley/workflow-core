// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildSweepLine,
	buildTriageReason,
	containerSweepGate,
	hasOpenChild,
} from "./container-retag.mts";

const ROOT = "/home/u/health-and-fitness";

describe("the refill loop's container sweep line (#6537)", () => {
	it("names each retag the run made", () => {
		const stdout = JSON.stringify({
			outcome: "OK",
			retagged: [
				{ number: 514, from: "takes:children", to: "takes:triage" },
				{ number: 9, from: "takes:to-tickets", to: "takes:children" },
			],
		});
		expect(buildSweepLine(ROOT, { stdout, out: stdout, failed: null })).toBe(
			`containers in ${ROOT}: retagged #514 takes:children → takes:triage, #9 takes:to-tickets → takes:children`,
		);
	});

	it("says nothing for a clean run that moved nothing", () => {
		const stdout = JSON.stringify({ outcome: "OK", retagged: [] });
		expect(
			buildSweepLine(ROOT, { stdout, out: stdout, failed: null }),
		).toBeNull();
	});

	it("names a failed run's exit and its envelope summary", () => {
		const stdout = JSON.stringify({
			outcome: "FAIL",
			summary: "FAIL: 1 label(s) that could not be retagged",
			retagged: [],
		});
		expect(
			buildSweepLine(ROOT, { stdout, out: stdout, failed: "exit 1" }),
		).toBe(
			`containers in ${ROOT}: exit 1: FAIL: 1 label(s) that could not be retagged`,
		);
	});

	it("falls back to the output's last line where no envelope parses", () => {
		expect(
			buildSweepLine(ROOT, {
				stdout: "",
				out: "node: one\ngh: not logged in",
				failed: "exit 2",
			}),
		).toBe(`containers in ${ROOT}: exit 2: gh: not logged in`);
	});
});

describe("why a container moves to takes:triage", () => {
	it("sends a spec through spec-commits.js first", () => {
		expect(buildTriageReason(514, ["kind:spec"])).toContain(
			"spec-commits.js 514",
		);
	});

	it("sends any other container straight to /triage's discharge call", () => {
		expect(buildTriageReason(514, ["kind:ticket"])).toBe(
			"its last child has closed, so /triage decides whether it is discharged.",
		);
	});
});

describe("the container sweep's cadence in each root (#6537)", () => {
	it("lets a root's first sweep through, holds it inside the cadence, and lets it through once the cadence has passed", () => {
		const isDue = containerSweepGate(300);
		expect(isDue(ROOT, 1000)).toBe(true);
		expect(isDue(ROOT, 1299)).toBe(false);
		expect(isDue("/home/u/other", 1299)).toBe(true);
		expect(isDue(ROOT, 1300)).toBe(true);
		expect(isDue(ROOT, 1301)).toBe(false);
	});
});

describe("whether a container still has an open child", () => {
	it("counts an open child that carries no URL, and leaves out only the one just closed", () => {
		const url = "https://github.com/acme/widgets/issues/7";
		const seven = { repo: "acme/widgets", number: 7 };
		expect(hasOpenChild([{ state: "open" }])).toBe(true);
		expect(
			hasOpenChild([{ state: "open", number: 7, html_url: url }], seven),
		).toBe(false);
		expect(
			hasOpenChild(
				[
					{
						state: "open",
						number: 7,
						html_url: "https://github.com/acme/other/issues/7",
					},
				],
				seven,
			),
		).toBe(true);
		expect(hasOpenChild([{ state: "closed" }])).toBe(false);
	});
});
