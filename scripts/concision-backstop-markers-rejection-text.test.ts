// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	changedCode,
	ME,
	marker,
	PARAGRAPH,
	readRecordedBase,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";

backstopFixture();

describe("pass markers — the mantahostels#139 change", () => {
	it("names a malformed findings= rather than reporting no pass at all", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=2 cuts applied (process-history clause)\n`,
		);

		const reason = run("stop");
		expect(reason).toContain(`.codereview-pass-${ME}`);
		expect(reason).toContain("rejected");
		expect(reason).toContain("not a number");
		expect(reason).toContain("2 cuts applied");
	});

	it("names a malformed base= the same way", () => {
		changedCode();
		marker(`.codereview-pass-${ME}`, "base=main\nfindings=0\n");

		const reason = run("stop");
		expect(reason).toContain("rejected");
		expect(reason).toContain("40-hex");
	});

	it("says nothing about a rejected marker when there is no marker", () => {
		changedCode();

		expect(run("stop")).not.toContain("rejected");
	});

	it("names a rejected prose marker too", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);
		marker(
			`.concision-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=one\n`,
		);

		const reason = run("stop");
		expect(reason).toContain(`.concision-pass-${ME}`);
		expect(reason).toContain("not a number");
	});

	it("truncates the offending value, which may be a whole paragraph", () => {
		changedCode();
		marker(
			`.codereview-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=${"x".repeat(500)}\n`,
		);

		const reason = run("stop") ?? "";
		expect(reason).toContain("not a number");
		expect(reason).not.toContain("x".repeat(60));
	});

	it("names the standard tier's order: dispatch, then commit and land (#6220)", () => {
		changedCode();

		expect(run("stop")).toContain(
			`in this order: ${readRuleText("review-order")}`,
		);
	});

	it("tells the session the marker command, with the base to pass", () => {
		changedCode();

		const reason = run("stop");
		expect(reason).toContain(
			`node ${coreFile("scripts/write-review-marker.js")} --base ${readRecordedBase()} --findings `,
		);
	});
});
