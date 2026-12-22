// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	GOOD,
	GOOD_B,
	LIKELY_TOP,
	priced,
	withRound,
} from "./lib/priced-options-guard-testkit.ts";
import {
	pricedOptionsSandbox,
	run,
	runInJob,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("the needs-input marker a background job owes (mantahostels#785)", () => {
	it("blocks a well-formed round that carries no marker", () => {
		const reason = runInJob(transcriptWith(GOOD))?.reason ?? "";
		expect(reason).toContain("needs input:");
		expect(reason).toContain("nothing but a human will wake this session");
	});

	it("allows the same round once the marker is there", () => {
		const text = `${GOOD}\n\nneeds input: which expiry period to publish.`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("reads the marker only on a line of its own", () => {
		const text = `${GOOD}\n\nI have no idea what it needs input: for.`;
		expect(runInJob(transcriptWith(text))?.reason ?? "").toContain(
			"needs input:",
		);
	});

	it("does not fire in an interactive session, which has no status line", () => {
		expect(run(transcriptWith(GOOD))).toBeNull();
	});

	it("does not fire on a turn that asks the founder nothing", () => {
		expect(
			runInJob(
				transcriptWith("Landed the fix and pushed it.\n\nresult: fix pushed."),
			),
		).toBeNull();
	});

	it("reports the format defect and the missing marker together", () => {
		const text = GOOD.replace(`${GOOD_B} `, "");
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("carries no Confidence line");
		expect(reason).toContain("needs input:");
	});
});

describe("a needs input: the message then undercuts (mantahostels#85)", () => {
	const ask =
		"Two options, both priced above.\n\nneeds input: pick a schedule (A, B or C)";

	it("blocks a marker that promises the session will keep working, quoting the promise", () => {
		const text = `${ask}. I'll then build the gate and set the date.`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("promises to keep working");
		expect(reason).toContain("I'll then build");
	});

	it("hands a promise in a paragraph BELOW the marker to the placement check", () => {
		const text = `${ask}.\n\nOnce you answer I will draft the chase email.`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("characters sit below it");
		expect(reason).not.toContain("promises to keep working");
	});

	it("allows a marker that asks for the decision and stops", () => {
		expect(runInJob(transcriptWith(withRound(`${ask}.`)))).toBeNull();
	});

	it("allows the promise when it sits above the marker", () => {
		const text = `With a schedule chosen I will build the gate.\n\n${ask}.`;
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("does not read a first person that is not a promise of work", () => {
		const text = `${ask}. I can't tell which you'd prefer and I'd rather not guess.`;
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("blocks a marker whose own line runs past the window, giving its distance from the end in characters", () => {
		const text = `needs input: ${"pick one of these and then. ".repeat(200)}`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("characters from the end");
		expect(reason).toContain("cannot see the marker at all");
	});

	it("leaves a marker with prose below it to the placement check", () => {
		const text = `${ask}.\n\n${"filler prose. ".repeat(400)}`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("characters sit below it");
		expect(reason).not.toContain("cannot see the marker at all");
	});

	it("does not fire in an interactive session, which has no status line", () => {
		const text = `${ask}. I'll then build the gate and set the date.`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("measures the last marker, not one quoted earlier in the message", () => {
		const quoted = "Blocked earlier with:\n\nneeds input: <the decision>\n\n";
		const text = `${quoted}${"filler prose. ".repeat(400)}\n\n${ask}.`;
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("does not fire on a turn carrying no marker at all", () => {
		const reason =
			runInJob(transcriptWith("Landed the fix. I'll push it next."))?.reason ??
			"";
		expect(reason).toContain("neither status marker");
		expect(reason).not.toContain("promises to keep working");
	});
});

describe("a needs input: written above the round it announces (#228)", () => {
	const round =
		"❓ **Q1** Which schedule?\n\n" +
		`(A) Nightly\nConfidence: ${priced(LIKELY_TOP)}. Cheapest to run.\n\n` +
		`(B) Weekly\nConfidence: ${priced(100 - LIKELY_TOP)}. Fewer wake-ups.\n\n` +
		"Relation: rivals.\n\n➡️ (A).";

	it("blocks the marker with the round written underneath", () => {
		const text = `needs input: pick a schedule.\n\n${round}`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("characters sit below it");
		expect(reason).toContain("needs input: <the decision you are blocked on");
	});

	it("allows the same round once the marker is the last line", () => {
		const text = `${round}\n\nneeds input: pick a schedule.`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("allows trailing blank lines after the marker", () => {
		const text = `${round}\n\nneeds input: pick a schedule.\n\n  \n`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("judges the last marker, not one quoted earlier", () => {
		const text =
			"Blocked earlier with:\n\nneeds input: <the decision>\n\n" +
			`${round}\n\nneeds input: pick a schedule.`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("stands down where a later result: governs the filing", () => {
		const text = "needs input: quoted.\n\nDelivered it.\n\nresult: done.";
		expect(runInJob(transcriptWith(text))?.reason ?? "").not.toContain(
			"characters sit below it",
		);
	});

	it("stands down where a later waiting: governs the filing", () => {
		const text =
			"needs input: quoted.\n\nDispatched it.\n\nwaiting: the agent.";
		expect(runInJob(transcriptWith(text))?.reason ?? "").not.toContain(
			"characters sit below it",
		);
	});

	it("does not fire in an interactive session, which has no status line", () => {
		const text = `needs input: pick a schedule.\n\n${round}`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("does not fire on a turn carrying no needs input: at all", () => {
		const text = `${round.replace("➡️ (A).", "")}\n\nresult: done.`;
		expect(runInJob(transcriptWith(text))?.reason ?? "").not.toContain(
			"characters sit below it",
		);
	});
});
