// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { markersDir } from "./lib/marker-root.js";
import {
	GOOD,
	LIKELY_TOP,
	priced,
} from "./lib/priced-options-guard-testkit.ts";
import {
	dir,
	pricedOptionsSandbox,
	run,
	runInJob,
	sid,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("a status marker carrying nothing after the colon (mantahostels#2013)", () => {
	const round =
		"❓ **Q2** — revised order\n\n" +
		"(A) Cut spawns in the heaviest test files.\n" +
		"Confidence: 55% (42% - 66%). The baseline shows only half is addressable.\n\n" +
		"(B) Gate suite launches at one at a time.\n" +
		`Confidence: ${priced(LIKELY_TOP)}. The arithmetic is straightforward.\n\n` +
		"Relation: independent, so any combination is takeable.\n\n" +
		"Recommendation: (B), then (A) on the top five files only.\n\n" +
		"Nothing is uncommitted.";

	it("blocks the bare marker that ended a round recommending an answer", () => {
		const text = `${round}\n\nneeds input:`;
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("bare `needs input:`");
		expect(reason).toContain("carrying nothing after the colon");
	});

	it("allows the same round once the marker says what it is for", () => {
		const text = `${round}\n\nneeds input: whether to take (B) before (A).`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("blocks a bare result: too", () => {
		const reason =
			runInJob(transcriptWith("Landed the fix and pushed it.\n\nresult:"))
				?.reason ?? "";
		expect(reason).toContain("bare `result:`");
	});

	it("blocks a bare waiting:", () => {
		const reason =
			runInJob(transcriptWith("Dispatched the sweep.\n\nwaiting:"))?.reason ??
			"";
		expect(reason).toContain("bare `waiting:`");
	});

	it("treats a marker followed only by whitespace as bare", () => {
		const reason =
			runInJob(transcriptWith(`${round}\n\nneeds input:   `))?.reason ?? "";
		expect(reason).toContain("carrying nothing after the colon");
	});

	it("judges the last marker, not a bare one quoted above a real one", () => {
		const text =
			"Blocked earlier with:\n\nneeds input:\n\n" +
			`${round}\n\nneeds input: whether to take (B) before (A).`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("blocks a bare marker sitting below a filled one of another kind, naming the bare one", () => {
		const text = "Landed it.\n\nresult: the guard is in.\n\nneeds input:";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("bare `needs input:`");
	});

	it("allows a filled marker below a bare one of ANOTHER kind", () => {
		const text =
			"Blocked earlier on a bare:\n\nneeds input:\n\n" +
			"Then finished it.\n\nresult: the guard is in and pushed.";
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("does not fire in an interactive session, which has no status line", () => {
		expect(run(transcriptWith(`${round}\n\nneeds input:`))).toBeNull();
	});

	it("does not fire on a turn carrying no marker at all", () => {
		const reason =
			runInJob(transcriptWith("Landed the fix. I'll push it next."))?.reason ??
			"";
		expect(reason).toContain("neither status marker");
		expect(reason).not.toContain("carrying nothing after the colon");
	});
});

describe("a `needs input:` with no round (mantahostels#2583)", () => {
	const prose =
		"Both commits are in and the issue is closed.\n\n" +
		"needs input: whether to fire the sweep now, or leave it to 01:00 UTC.";

	it("blocks it in a background job, and says what to write instead", () => {
		const reason = runInJob(transcriptWith(prose))?.reason ?? "";
		expect(reason).toContain("with no `❓ **Qn**` round above it");
		expect(reason).toContain("(A) <option>");
		expect(reason).toContain("Confidence: 70% (60% - 80%)");
	});

	it("allows it in an interactive session, where he can ask again", () => {
		expect(run(transcriptWith(prose))).toBeNull();
	});

	it("allows a `needs input:` that does sit under a round", () => {
		const text = `${GOOD}\n\nneeds input: which of (A) or (B) to take.`;
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("does not fire where the governing marker is `result:`", () => {
		const text = "Shipped it, nothing outstanding.\n\nresult: the guard is in.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).not.toContain("round above it");
	});

	it("does not fire on a `needs input:` a later marker supersedes", () => {
		const text =
			"needs input: whether to push.\n\nOn reflection, it is running:\n\n" +
			"waiting: the suite.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).not.toContain("round above it");
	});

	it("spends its own block counter, not the round-shape one", () => {
		runInJob(transcriptWith(prose));
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.needs-input-round-nagged-${sid}`),
			),
		).toBe(true);
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
			),
		).toBe(false);
	});
});
