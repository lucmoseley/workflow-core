// @vitest-environment node

import { describe, expect, it } from "vitest";
import { GUARD } from "./lib/priced-options-guard-testkit.ts";
import {
	dir,
	pricedOptionsSandbox,
	run,
	sid,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";
import { readStopGuardBlockWithin } from "./lib/stop-guard-testkit.ts";

pricedOptionsSandbox();

const THREE_OPTIONS =
	"(A) Build the partial launch now.\n" +
	"Confidence: 71% (60% - 80%). Drives it: it is what the command means.\n\n" +
	"(B) Make --force take issue numbers.\n" +
	"Confidence: 55% (45% - 65%). Drives it: it preserves the set as the unit.\n\n" +
	"(C) Leave it exactly as it is.\n" +
	"Confidence: 62% (50% - 72%). Drives it: the gate has one firing.\n";

describe("a recommendation that contradicts its own prices", () => {
	it("blocks the recommendation of the option priced lowest, quoting the higher prices and the ruling ticket", () => {
		const reason =
			run(transcriptWith(`${THREE_OPTIONS}\nMy recommendation is (C).`))
				?.reason ?? "";
		expect(reason).toContain("62%");
		expect(reason).toContain("71%");
		expect(reason).toContain("#1344");
	});

	it("names the axis mismatch as the likelier fault, not the wording", () => {
		const reason =
			run(transcriptWith(`${THREE_OPTIONS}\nMy recommendation is (C).`))
				?.reason ?? "";
		expect(reason).toContain("DIFFERENT propositions");
		expect(reason).toContain("Why not (A)");
	});

	it("allows it once a Why not line names the option passed over", () => {
		const text =
			`${THREE_OPTIONS}\nMy recommendation is (C).\n\n` +
			"**Why not (A):** it changes a gate with one firing to its name.";
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("still blocks when the Why not line names the wrong option", () => {
		const text =
			`${THREE_OPTIONS}\nMy recommendation is (C).\n\n` +
			"**Why not (B):** more flags on a young gate.";
		expect(run(transcriptWith(text))?.reason ?? "").toContain("#1344");
	});

	it("allows a recommendation of the highest-priced option", () => {
		expect(
			run(transcriptWith(`${THREE_OPTIONS}\nMy recommendation is (A).`)),
		).toBeNull();
	});

	it("allows options priced equally", () => {
		const text =
			"(A) Do it now.\nConfidence: 60% (50% - 70%). Drives it: cheap.\n\n" +
			"(B) Do it later.\nConfidence: 60% (50% - 70%). Drives it: also cheap.\n\n" +
			"I recommend (B).";
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("attributes a letter to its own question by the number in front of it", () => {
		const second =
			"\n(A) Launch both now.\n" +
			"Confidence: 64% (52% - 75%). Drives it: one carries urgent.\n\n" +
			"(B) Launch one alone.\n" +
			"Confidence: 70% (60% - 79%). Drives it: measured headroom.\n";
		const reason =
			run(
				transcriptWith(
					`${THREE_OPTIONS}${second}\nMy recommendation is 1(C) and 2(B).`,
				),
			)?.reason ?? "";
		expect(reason).toContain("Q1 (C)");
		expect(reason).not.toContain("Q2");
	});

	it("skips a bare letter where more than one question could own it", () => {
		const second =
			"\n(A) Launch both now.\n" +
			"Confidence: 64% (52% - 75%). Drives it: one carries urgent.\n\n" +
			"(B) Launch one alone.\n" +
			"Confidence: 70% (60% - 79%). Drives it: measured headroom.\n";
		expect(
			run(transcriptWith(`${THREE_OPTIONS}${second}\nI recommend (C).`)),
		).toBeNull();
	});

	it("leaves a message with no recommendation alone", () => {
		expect(run(transcriptWith(THREE_OPTIONS))).toBeNull();
	});

	it("reads a recommendation with a long blank stretch mid-line, promptly", () => {
		const block = readStopGuardBlockWithin(GUARD, {
			dir,
			sid,
			transcript: transcriptWith(
				`${THREE_OPTIONS}\nMy recommendation is${" ".repeat(100_000)}the third, (C).`,
			),
		});
		expect(block?.reason).toContain("#1344");
	});
});

describe("accounting for every option passed over, not just the top one", () => {
	it("reads each question's own Why not line, not only the first (mantahostels#1344)", () => {
		const text =
			"(A) One.\nConfidence: 71% (60% - 80%). Drives it: a reason.\n\n" +
			"(B) Two.\nConfidence: 55% (45% - 65%). Drives it: a reason.\n\n" +
			"**Why not (A):** it costs a week.\n\n" +
			"(A) Three.\nConfidence: 60% (50% - 70%). Drives it: a reason.\n\n" +
			"(B) Four.\nConfidence: 80% (70% - 88%). Drives it: a reason.\n\n" +
			"**Why not (B):** the same week.\n\n" +
			"My recommendation is 1(B) and 2(A).";
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("blocks while an option priced above the recommendation is unaccounted for, naming the option still owed a Why not", () => {
		const text =
			"(A) One.\nConfidence: 71% (60% - 80%). Drives it: a reason.\n\n" +
			"(B) Two.\nConfidence: 62% (50% - 72%). Drives it: a reason.\n\n" +
			"(C) Three.\nConfidence: 55% (45% - 65%). Drives it: a reason.\n\n" +
			"**Why not (A):** it costs a week.\n\nI recommend (C).";
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("Why not (B)");
	});

	it("clears once every option above it is accounted for", () => {
		const text =
			"(A) One.\nConfidence: 71% (60% - 80%). Drives it: a reason.\n\n" +
			"(B) Two.\nConfidence: 62% (50% - 72%). Drives it: a reason.\n\n" +
			"(C) Three.\nConfidence: 55% (45% - 65%). Drives it: a reason.\n\n" +
			"**Why not (A):** it costs a week.\n" +
			"**Why not (B):** it needs the same week.\n\nI recommend (C).";
		expect(run(transcriptWith(text))).toBeNull();
	});
});

describe("a recommendation that restates the option it names", () => {
	it("blocks though the restatement opens a second run of letters (mantahostels#1344)", () => {
		const text =
			`${THREE_OPTIONS}\nMy recommendation:\n\n` +
			"(C) Leave it exactly as it is — the effort belongs elsewhere.";
		expect(run(transcriptWith(text))?.reason ?? "").toContain("#1344");
	});

	it("keeps a numbered letter on its own question across a restatement (mantahostels#1344)", () => {
		const second =
			"\n(A) Launch both now.\n" +
			"Confidence: 64% (52% - 75%). Drives it: one carries urgent.\n\n" +
			"(B) Launch one alone.\n" +
			"Confidence: 70% (60% - 79%). Drives it: measured headroom.\n";
		const text =
			`${THREE_OPTIONS}\n(C) Leave it exactly as it is — restated.\n` +
			`${second}\nMy recommendation is 1(A) and 2(A).`;
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("Q2 (A)");
	});

	it("allows a restatement of the option priced highest (mantahostels#1344)", () => {
		const text =
			`${THREE_OPTIONS}\nMy recommendation:\n\n` +
			"(A) Build the partial launch now — it is what the command means.";
		expect(run(transcriptWith(text))).toBeNull();
	});
});

describe("what the restatement filter must not swallow", () => {
	it("keeps a question numbered where one of its options is unpriced (mantahostels#1344)", () => {
		const text =
			"(A) Publish the ladder.\n" +
			"Confidence: 80% (70% - 88%). Drives it: the design is settled.\n\n" +
			"(B) Wait for the second vendor.\n" +
			"No figure: the vendor's terms are unknowable from here.\n\n" +
			"(A) Run the sweep nightly.\n" +
			"Confidence: 40% (30% - 50%). Drives it: it doubles the cost.\n\n" +
			"(B) Run it four times a day.\n" +
			"Confidence: 90% (85% - 95%). Drives it: it is what runs today.\n\n" +
			"My recommendation is 1(A) and 2(B).";
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("reads the line below only where it restates an option (mantahostels#1344)", () => {
		const text =
			`${THREE_OPTIONS}\nMy recommendation:\n\n` +
			"Ruling out (C) leaves the two above to choose between.";
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("does not read the line below a sentence that recommends nothing (mantahostels#1344)", () => {
		const text =
			"(A) Build the partial launch now.\n" +
			"Confidence: 71% (60% - 80%). Drives it: it is what the command means.\n\n" +
			"(B) Leave it exactly as it is.\n" +
			"Confidence: 55% (45% - 65%). Drives it: the gate has one firing.\n\n" +
			"I do not recommend deciding today.\n" +
			"(B) above is the cheaper path if you disagree.";
		expect(run(transcriptWith(text))).toBeNull();
	});
});
