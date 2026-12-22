// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	GOOD,
	GOOD_B,
	PENDING_LAUNCH,
	withRound,
} from "./lib/priced-options-guard-testkit.ts";
import {
	pricedOptionsSandbox,
	run,
	runInJob,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("a background job that ends carrying no marker at all (mantahostels#1200)", () => {
	const done =
		"Landed the fix, ran the suite green and pushed it as ba5b98a.\n\n" +
		"Next up is the predictor symmetry fix.";

	it("blocks the finished report that names neither status", () => {
		const reason = runInJob(transcriptWith(done))?.reason ?? "";
		expect(reason).toContain("neither");
		expect(reason).toContain("result:");
		expect(reason).toContain("needs input:");
	});

	it("allows the same message once it carries result:", () => {
		expect(
			runInJob(transcriptWith(`${done}\n\nresult: fix landed.`)),
		).toBeNull();
	});

	it("allows a message carrying needs input:", () => {
		const text = "Assessed the three CLIs.\n\nneeds input: which to add.";
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("refuses a waiting: hand-off, even while a launch is out (#5395)", () => {
		const text =
			"Dispatched the standards reviewer.\n\n" +
			"waiting: the review agent's completion notification.";
		expect(
			runInJob(transcriptWith(text, [PENDING_LAUNCH]))?.reason ?? "",
		).toContain("background job on `waiting:`");
	});

	it("does not fire in an interactive session, which has no status line", () => {
		expect(run(transcriptWith(done))).toBeNull();
	});

	it("says nothing extra on a question round, which its own check covers", () => {
		const reason = runInJob(transcriptWith(GOOD))?.reason ?? "";
		expect(reason).toContain("needs input:");
		expect(reason).not.toContain("neither");
	});
});

describe("a status marker decorated rather than bare (mantahostels#3426)", () => {
	const report = "Landed the fix and pushed it as ba5b98a.";

	it.each([
		["a backticked result:", "`result:` fix landed.", "`"],
		["a bold waiting:", "**waiting:** the review agent.", "**"],
		["a quoted needs input:", "> needs input: which CLI to add.", ">"],
	])(
		"refuses %s by its decoration, not as missing, naming the decoration and offering the bare marker as the way out",
		(_what, marker, deco) => {
			const reason =
				runInJob(transcriptWith(`${report}\n\n${marker}`))?.reason ?? "";
			expect(reason).toContain("decorated");
			expect(reason).toContain(`\`${deco}\``);
			expect(reason).toContain("Rewrite the same marker bare");
			expect(reason).not.toContain("carrying neither");
		},
	);

	it("names the decoration where the closer sits before the colon", () => {
		const reason =
			runInJob(transcriptWith(`${report}\n\n**result**: fix landed.`))
				?.reason ?? "";
		expect(reason).toContain("decorated");
		expect(reason).not.toContain("carrying neither");
	});

	it("names a decorated needs input: under a question round", () => {
		const reason =
			runInJob(transcriptWith(`${GOOD}\n\n**needs input:** the expiry.`))
				?.reason ?? "";
		expect(reason).toContain("decorated");
		expect(reason).not.toContain("nothing but a human will wake");
	});

	it("allows a bare marker even with a decorated one quoted above it", () => {
		const text = `${report}\n\n> result: an example line.\n\nresult: fix landed.`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("reads a marker mentioned mid-sentence as prose, not decoration", () => {
		const reason =
			runInJob(transcriptWith(`${report} The guard wants a \`result:\` line.`))
				?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
		expect(reason).not.toContain("decorated");
	});

	it("does not fire in an interactive session", () => {
		expect(
			run(transcriptWith(`${report}\n\n\`result:\` fix landed.`)),
		).toBeNull();
	});
});

describe("a result: the message then buries (mantahostels#1210)", () => {
	const report =
		"Two commits pushed, tests green, claims released.\n\n" +
		"CI has not tested the sha and the next sweep is 8h 50m away. " +
		"The triaged issue stays open carrying deferred work.";

	it("blocks a marker written above the report it summarises, giving the result: form to end on instead", () => {
		const text = `result: triage complete.\n\n${report}`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still running");
		expect(reason).toContain("result: <what was delivered");
	});

	it("allows the same report once the marker is the last line", () => {
		const text = `${report}\n\nresult: triage complete.`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("allows trailing blank lines after the marker", () => {
		const text = `${report}\n\nresult: triage complete.\n\n  \n`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("blocks a marker whose own line runs past the window, giving its distance from the end in characters", () => {
		const text = `result: ${"delivered and delivered. ".repeat(200)}`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("characters from the end");
		expect(reason).toContain("cannot see the marker at all");
	});

	it("does not fire in an interactive session, which has no status line", () => {
		expect(run(transcriptWith(`result: done.\n\n${report}`))).toBeNull();
	});

	it("does not fire on a turn carrying no result: at all", () => {
		const text = `${report}\n\nneeds input: which sweep to wait for.`;
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("ignores a result: quoted above the real needs input: marker", () => {
		const text =
			"Blocked earlier with:\n\nresult: <what was delivered>\n\n" +
			`${report}\n\nneeds input: which sweep to wait for.`;
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("ignores a result: quoted above the real waiting: marker", () => {
		const text =
			"Blocked earlier with:\n\nresult: <what was delivered>\n\n" +
			"Dispatched the reviewer.\n\nwaiting: its completion notification.";
		expect(
			runInJob(transcriptWith(text, [PENDING_LAUNCH]))?.reason ?? "",
		).not.toContain("writes `result:` and then keeps going");
	});

	it("measures the last result:, not one quoted earlier", () => {
		const text =
			"Blocked earlier with:\n\nresult: <what was delivered>\n\n" +
			`${report}\n\nresult: triage complete.`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("reports every defect in one block, charging each counter (mantahostels#2786)", () => {
		const text =
			GOOD.replace(`${GOOD_B} `, "") +
			"\n\nresult: expiry options priced.\n\nMore report below.";
		const transcript = transcriptWith(text);
		const phrases = [
			"carries no Confidence line",
			"nothing but a human will wake this session",
			"and then keeps going",
		];
		for (let i = 0; i < 3; i++) {
			const reason = runInJob(transcript)?.reason ?? "";
			for (const phrase of phrases) expect(reason).toContain(phrase);
		}
		expect(runInJob(transcript)).toBeNull();
	});
});
