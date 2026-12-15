// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { markersDir } from "./lib/marker-root.js";
import {
	GOOD,
	GOOD_B,
	GUARD,
	LIKELY_TOP,
	PENDING_LAUNCH,
	priced,
	pricedGuard,
	withRound,
} from "./lib/priced-options-guard-testkit.ts";
import { EXEMPT_NAMES } from "./lib/priced-options-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { readStopGuardBlockWithin } from "./lib/stop-guard-testkit.ts";
import { readProgramLibs } from "./lib-closure-fixture.ts";

let dir: string;
let sid: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "priced-options-"));
	sid = `test-session-${Math.random().toString(36).slice(2)}`;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const { transcriptWith, run, runInJob } = pricedGuard(() => ({ dir, sid }));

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

	it("names the misplacement in the same block as the approval-seeking check (mantahostels#2786)", () => {
		const text = "result: assessed.\n\nSay the word and I'll wire it in.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("say the word");
		expect(reason).toContain("still running");
	});
});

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

describe("the bucket-deciding checks keep their own block budget (mantahostels#2544)", () => {
	const unpriced = `${GOOD.replace(`${GOOD_B} `, "")}\n\nneeds input: the expiry period.`;
	const noMarker = "Both commits are in, #2532 is closed. Nothing else ran.";

	function spendShared(text: string) {
		const transcript = transcriptWith(text);
		for (let i = 0; i < 3; i++) expect(runInJob(transcript)).not.toBeNull();
		expect(runInJob(transcript)).toBeNull();
	}

	it("still refuses an unmarked final turn after three round-shape blocks", () => {
		spendShared(unpriced);
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
	});

	it("still refuses an unmarked final turn after three waiting: blocks", () => {
		spendShared("Dispatched it.\n\nwaiting: the notification.");
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
	});

	const bucket: [string, string, string][] = [
		[
			"a result: with the report below it",
			"result: assessed.\n\nMore report below.",
			"still running",
		],
		[
			"a result: that still asks for approval",
			"result: assessed.\n\nSay the word and I'll wire it in.",
			"say the word",
		],
		[
			"a needs input: trailed by promised work",
			`${GOOD}\n\nneeds input: the expiry period. I'll then wire it in.`,
			"promises to keep working",
		],
		[
			"a round carrying no needs input: line",
			GOOD,
			"nothing but a human will wake this session",
		],
		[
			"a status marker with nothing after its colon",
			`${GOOD}\n\nneeds input:`,
			"carrying nothing after the colon",
		],
		[
			"a needs input: with the round below it (#228)",
			`needs input: the expiry period.\n\n${GOOD}`,
			"characters sit below it",
		],
	];

	it.each(bucket)(
		"still refuses %s after three round-shape blocks, in the wording of that limb",
		(_what, text, expected) => {
			spendShared(unpriced);
			expect(runInJob(transcriptWith(text))?.reason ?? "").toContain(expected);
		},
	);

	it.each(bucket)(
		"spending %s's own counter leaves the unmarked check armed",
		(_what, text, expected) => {
			const own = transcriptWith(text);
			for (let i = 0; i < 3; i++)
				expect(runInJob(own)?.reason ?? "").toContain(expected);
			const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
			expect(reason).toContain("carrying neither status marker");
		},
	);

	it("still caps the unmarked check itself at three, so no loop is unbounded", () => {
		const transcript = transcriptWith(noMarker);
		for (let i = 0; i < 3; i++) expect(runInJob(transcript)).not.toBeNull();
		expect(runInJob(transcript)).toBeNull();
	});
});

describe("the ceiling every shape and filing limb shares (mantahostels#2786)", () => {
	const unpriced = `${GOOD.replace(`${GOOD_B} `, "")}\n\nneeds input: the expiry period.`;
	const turns = [
		unpriced,
		"Both commits are in. Nothing else ran.",
		"Landed it.\n\nresult:",
		"needs input: whether to widen the guard.",
		"result: assessed.\n\nSay the word and I'll wire it in.",
	];

	it("blocks five times and then goes quiet", () => {
		for (const text of turns)
			expect(runInJob(transcriptWith(text))).not.toBeNull();
		expect(runInJob(transcriptWith(unpriced))).toBeNull();
	});

	it("says it has gone quiet, rather than falling silent", () => {
		for (const text of turns.slice(0, 4)) runInJob(transcriptWith(text));
		const reason = runInJob(transcriptWith(turns[4]))?.reason ?? "";
		expect(reason).toContain("last Stop block of the session");
		expect(reason).toContain("get this one right unaided");
		expect(reason).toContain("checks count separately and may still block");
		for (const name of EXEMPT_NAMES) expect(reason).toContain(name);
	});

	it("holds the notice back until the last block", () => {
		for (const text of turns.slice(0, 3)) runInJob(transcriptWith(text));
		const reason = runInJob(transcriptWith(turns[3]))?.reason ?? "";
		expect(reason).not.toContain("last Stop block of the session");
	});

	it("tells the session when reply shape has spent its share", () => {
		for (const text of turns.slice(0, 3)) runInJob(transcriptWith(text));
		const reason = runInJob(transcriptWith(turns[3]))?.reason ?? "";
		expect(reason).toContain("will not refuse a turn for reply shape alone");
		expect(reason).toContain("checks count separately and may still block");
		for (const name of EXEMPT_NAMES) expect(reason).toContain(name);
	});

	it("never tells it twice, nor before", () => {
		for (const text of turns.slice(0, 2)) runInJob(transcriptWith(text));
		expect(runInJob(transcriptWith(turns[2]))?.reason ?? "").not.toContain(
			"for reply shape alone",
		);
		runInJob(transcriptWith(turns[3]));
		expect(runInJob(transcriptWith(turns[4]))?.reason ?? "").not.toContain(
			"for reply shape alone",
		);
	});
});

describe("the ceiling is reserved by stake tier (mantahostels#3430)", () => {
	const unpriced = `${GOOD.replace(`${GOOD_B} `, "")}\n\nneeds input: the expiry period.`;
	const noRound = "needs input: whether to widen the guard.";
	const noMarker = "Both commits are in. Nothing else ran.";

	function spendFourOnShape() {
		for (let i = 0; i < 3; i++)
			expect(runInJob(transcriptWith(unpriced))).not.toBeNull();
		expect(runInJob(transcriptWith(noRound))).not.toBeNull();
	}

	it("still refuses an unmarked turn after four shape blocks, saying it is the last Stop block of the session", () => {
		spendFourOnShape();
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
		expect(reason).toContain("last Stop block of the session");
	});

	it("lets a shape-only turn stop at SESSION_MAX - 1", () => {
		spendFourOnShape();
		expect(runInJob(transcriptWith(noRound))).toBeNull();
		expect(runInJob(transcriptWith(noMarker))).not.toBeNull();
	});

	it("carries the shape reasons on a mixed turn in the reserved block", () => {
		spendFourOnShape();
		const mixed = `${noRound} I'll then wire it in.`;
		const reason = runInJob(transcriptWith(mixed))?.reason ?? "";
		expect(reason).toContain("promises to keep working");
		expect(reason).toContain("round above it");
	});

	it("tells a filing-only fourth block that shape has gone quiet", () => {
		for (let i = 0; i < 3; i++) runInJob(transcriptWith(unpriced));
		const reason = runInJob(transcriptWith(noMarker))?.reason ?? "";
		expect(reason).toContain("carrying neither status marker");
		expect(reason).toContain("will not refuse a turn for reply shape alone");
		expect(runInJob(transcriptWith(noRound))).toBeNull();
	});

	it("charges a waiting: to its own counter, not the shape one", () => {
		runInJob(transcriptWith("Dispatched it.\n\nwaiting: the notification."));
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.waiting-in-job-nagged-${sid}`),
			),
		).toBe(true);
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
			),
		).toBe(false);
	});
});

describe("a lib that will not load (#2645)", () => {
	it("blocks the stop naming it, then lets the re-stop and an unread payload through", () => {
		const scripts = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(path.join(scripts, "lib"), { recursive: true });
		const program = "guard-priced-options.js";
		for (const f of [
			program,
			...readProgramLibs(program).map((l) => `lib/${l}`),
		])
			fs.copyFileSync(path.join(__dirname, f), path.join(scripts, f));
		fs.rmSync(path.join(scripts, "lib", "shell-var-name.js"));
		const runBroken = (input: string) => {
			const r = runInProcess(path.join(scripts, program), [], {
				stdin: input,
				env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(dir, "config") },
			});
			expect(r.status).toBe(0);
			return r.stdout;
		};
		const payload = { session_id: sid, last_assistant_message: "Done." };

		const block = JSON.parse(runBroken(JSON.stringify(payload)));
		expect(block.decision).toBe("block");
		expect(block.reason).toContain("shell-var-name");
		expect(
			runBroken(JSON.stringify({ ...payload, stop_hook_active: true })),
		).toBe("");
		expect(runBroken("not json")).toBe("");
	});
});
