// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOSE_GAP } from "./lib/close-rivals.js";
import { recordsDir } from "./lib/hook-record.js";
import { markersDir } from "./lib/marker-root.js";
import {
	GOOD,
	GOOD_B,
	LIKELY_TOP,
	priced,
	pricedGuard,
	withRound,
} from "./lib/priced-options-guard-testkit.ts";
import { buildBashCall } from "./lib/transcript-testkit.ts";

let dir: string;
let sid: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "priced-options-"));
	sid = `test-session-${Math.random().toString(36).slice(2)}`;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const {
	transcriptWith,
	runGuardCli,
	runGuard,
	run,
	runWithMessage,
	runInJobWithMessage,
	runInJob,
} = pricedGuard(() => ({ dir, sid }));

describe("the figures derived from LIKELY_TOP", () => {
	it("keep every band between 0 and 100", () => {
		for (const figure of [
			LIKELY_TOP,
			100 - LIKELY_TOP,
			100 - LIKELY_TOP - 10,
		]) {
			expect(figure - 5, String(figure)).toBeGreaterThanOrEqual(0);
			expect(figure + 5, String(figure)).toBeLessThanOrEqual(100);
		}
	});

	it("keep GOOD's pair apart, and the no-sum pair's sum off 100", () => {
		expect(LIKELY_TOP - (100 - LIKELY_TOP)).toBeGreaterThan(CLOSE_GAP);
		expect(Math.abs(LIKELY_TOP + 10 - 100)).toBeGreaterThan(5);
	});
});

describe("a well-formed round", () => {
	it("allows the stop", () => {
		expect(run(transcriptWith(GOOD))).toBeNull();
	});

	it("allows an en-dash band and a three-digit figure", () => {
		const text = GOOD.replace(
			priced(LIKELY_TOP),
			`${LIKELY_TOP}% (${LIKELY_TOP - 5}% – 100%)`,
		);
		expect(text).not.toBe(GOOD);
		expect(run(transcriptWith(text))).toBeNull();
	});
});

describe("scope", () => {
	it("ignores a message carrying no round marker, questions and all", () => {
		const text = "Should we do this? I think yes. Maybe (A) or (B), unpriced.";
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("ignores a subagent's message and reads only the outgoing one", () => {
		const file = transcriptWith(GOOD, [
			{
				type: "assistant",
				isSidechain: true,
				message: {
					content: [{ type: "text", text: "❓ **Q9** - **Bad**: pick one." }],
				},
			},
		]);
		expect(run(file)).toBeNull();
	});

	it("does not reach back past the last user turn", () => {
		const file = path.join(dir, `${sid}.jsonl`);
		fs.writeFileSync(
			file,
			`${[
				{
					type: "assistant",
					message: {
						content: [{ type: "text", text: "❓ **Q8** - **Old**: pick." }],
					},
				},
				{ type: "user", message: { content: "next" } },
				{
					type: "assistant",
					message: { content: [{ type: "text", text: "All done." }] },
				},
			]
				.map((r) => JSON.stringify(r))
				.join("\n")}\n`,
		);
		expect(run(file)).toBeNull();
	});
});

describe("the defects it names", () => {
	it("catches choices in prose with one recommendation", () => {
		const text = `❓ **Q1** - **Expiry period**: Should a code last twelve months, or never expire? Twelve months matches the season; no expiry is simpler but leaves a liability.

➡️ Twelve months.`;
		const block = run(transcriptWith(text));
		expect(block?.decision).toBe("block");
		expect(block?.reason).toContain("Q1: it offers no lettered options at all");
	});

	it("catches options listed as a numbered list", () => {
		const text = `❓ **Q2** - **Expiry**: Which?

1. Twelve months
2. No expiry

➡️ 1.`;
		expect(run(transcriptWith(text))?.reason).toContain(
			"Q2: its options are listed as a numbered list",
		);
	});

	it("catches options listed as a bulleted list", () => {
		const text = `❓ **Q3** - **Expiry**: Which?

- Twelve months
- No expiry

➡️ The first.`;
		expect(run(transcriptWith(text))?.reason).toContain(
			"Q3: its options are listed as a bulleted list",
		);
	});

	it("names the specific lettered option missing a Confidence line", () => {
		const text = GOOD.replace(
			`${GOOD_B} Simplest to explain, but leaves an open liability.`,
			"Simplest to explain.",
		);
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("option (B) carries no Confidence line");
		const defectLine =
			reason.split("\n").find((l) => l.startsWith("Q1:")) ?? "";
		expect(defectLine).not.toContain("(A)");
	});

	it("catches a bare percentage with no error band, naming the option", () => {
		const text = GOOD.replace(GOOD_B, `Confidence: ${100 - LIKELY_TOP}%.`);
		expect(run(transcriptWith(text))?.reason).toContain(
			"option (B) gives a bare percentage with no error band",
		);
	});

	it("catches a table", () => {
		const text = `❓ **Q4** - **Expiry**: Which?

| Option | Confidence |
| --- | --- |
| Twelve months | 62% (55% - 70%) |
| No expiry | 25% (15% - 35%) |

➡️ Twelve months.`;
		expect(run(transcriptWith(text))?.reason).toContain(
			"lays the options out as a table",
		);
	});

	it("catches a horizontal rule between options", () => {
		const text = GOOD.replace(
			"(B) No expiry at all",
			"---\n\n(B) No expiry at all",
		);
		expect(run(transcriptWith(text))?.reason).toContain(
			"separates the options with a horizontal rule",
		);
	});

	it("reports every defective question in one block", () => {
		const text = `❓ **Q1** - **A**: which?

1. this
2. that

❓ **Q2** - **B**: which?

- this
- that`;
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("Q1:");
		expect(reason).toContain("Q2:");
		expect(reason).toContain("2 of them break");
	});

	it("leaves a well-formed question out of the defect list", () => {
		const text = `${GOOD}\n\n❓ **Q2** - **Owner**: who owns it?\n\n1. me\n2. you`;
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("Q2:");
		expect(reason).not.toContain("Q1:");
		expect(reason).toContain("1 of them break");
	});
});

describe("the escape", () => {
	it("allows an option that declares its figure unknowable", () => {
		const text = `❓ **Q5** - **Timing**: When will the regulator answer?

(A) Within a quarter
Confidence: unknowable — no published service standard exists.

(B) Longer
Confidence: unknowable — same reason.

Relation: (A) and (B) are mutually exclusive — the answer is one date or the other.

➡️ Plan for (B).`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("allows the escape in the word the rule's comment uses (#1008)", () => {
		const text = GOOD.replace(
			`${GOOD_B} Simplest to explain, but leaves an open liability.`,
			"Confidence: genuinely ungroundable.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	describe("as the refusal teaches it (#1008)", () => {
		const unpriced = GOOD.replace(`${GOOD_B} `, "");
		const reason = () => run(transcriptWith(unpriced))?.reason ?? "";

		it("names every escape word", () => {
			const words = [
				"unknowable",
				"ungroundable",
				"unquantifiable",
				"not quantifiable",
				"subjective",
			];
			const text = reason();
			for (const w of words) expect(text).toContain(`\`${w}\``);
		});

		it("passes each word it recommends, fed back", () => {
			const list = reason().match(/say why — ((?:`[^`]+`(?:, )?)+)/)?.[1];
			const words = [...(list ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]);
			expect(words.length).toBeGreaterThan(1);
			for (const w of words) {
				const fixed = unpriced.replace(
					"Simplest to explain, but leaves an open liability.",
					`Confidence: ${w} — it turns on how members read it.`,
				);
				expect(run(transcriptWith(fixed)), w).toBeNull();
			}
		});
	});

	it("does not let one option's escape cover another's missing price", () => {
		const text = `❓ **Q6** - **Timing**: Which?

(A) Within a quarter
Confidence: unknowable — no published service standard.

(B) Longer
Because it feels slow.

Relation: (A) and (B) conflict on the date.

➡️ (B).`;
		expect(run(transcriptWith(text))?.reason).toContain(
			"option (B) carries no Confidence line",
		);
	});
});

describe("the message it sends back", () => {
	const blocked = () => run(transcriptWith("❓ **Q1** - **X**: pick one."));

	it("prints no round template back at the founder", () => {
		const block = blocked();
		const whole = block?.reason ?? "";
		expect(whole).not.toContain("❓");
		expect(whole).not.toContain("Confidence:");
		expect(whole).not.toContain("(A) <the first option");
	});

	it("opens on the machine-directed notice, then the whole correction", () => {
		const block = blocked();
		const reason = block?.reason ?? "";
		const [notice, ...rest] = reason.split("\n\n");
		expect(notice).toContain("machine-directed");
		expect(notice).toContain("nothing for you to answer");
		expect(reason).toContain("Q1:");
		expect(rest.join("\n\n")).toContain("RE-SEND");
	});

	it("emits no systemMessage at all", () => {
		expect(blocked()).not.toHaveProperty("systemMessage");
	});

	it("names no question where the fault was not a question's", () => {
		const reason =
			runInJobWithMessage("Landed it.\n\nresult: done\n\nShall I push?")
				?.reason ?? "";
		expect(reason).not.toContain("Q1:");
	});

	it("asks for the corrected question only, indexed by a needs-input line", () => {
		const reason = blocked()?.reason ?? "";
		expect(reason).toContain("RE-SEND ONLY THE CORRECTED QUESTION");
		expect(reason).toContain("not the whole round");
		expect(reason).toContain("`needs input:` line enumerating");
	});

	const blockedAt = () =>
		runGuard(transcriptWith("❓ **Q1** - **X**: pick one."), null, {
			WFC_OUTPUT_STYLE: undefined,
		})?.reason ?? "";

	it("points at core-voice.md where the host declares no output style", () => {
		const reason = blockedAt();
		expect(reason).toContain("`.claude/output-styles/core-voice.md`");
	});

	it("points at the host's declared output style (#448)", () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({
				overrides: { output_style: ".claude/output-styles/manta-voice.md" },
			}),
		);
		const reason = blockedAt();
		expect(reason).toContain("`.claude/output-styles/manta-voice.md`");
		expect(reason).not.toContain("core-voice.md");
	});

	it("says the two templates compose, so the round marker is not the defect", () => {
		const reason = blocked()?.reason ?? "";
		expect(reason).toContain("compose");
	});

	it("forbids inventing a figure to satisfy the check", () => {
		const reason =
			run(transcriptWith("❓ **Q1** - **X**: pick one."))?.reason ?? "";
		expect(reason).toContain("a figure you made up to satisfy this check");
	});
});

describe("the loop is bounded", () => {
	it("blocks three times then lets the turn through", () => {
		const file = transcriptWith("❓ **Q1** - **X**: pick one.");
		expect(run(file)?.decision).toBe("block");
		expect(run(file)?.decision).toBe("block");
		expect(run(file)?.decision).toBe("block");
		expect(run(file)).toBeNull();
	});

	it("counts nothing on a turn it allows", () => {
		const good = transcriptWith(GOOD);
		expect(run(good)).toBeNull();
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
			),
		).toBe(false);
	});
});

describe("it fails silent", () => {
	it("exits 0 and says nothing on a payload that is not JSON", () => {
		const res = runGuardCli({
			stdin: "not json",
			cwd: dir,
			env: { ...process.env, WFC_REPO_ROOT: dir },
		});
		expect(res.status).toBe(0);
		expect(res.stdout.trim()).toBe("");
	});

	it("exits 0 and says nothing when the transcript is missing", () => {
		expect(run(path.join(dir, "absent.jsonl"))).toBeNull();
	});

	it("exits 0 and says nothing on a transcript of unparseable lines", () => {
		const file = path.join(dir, `${sid}.jsonl`);
		fs.writeFileSync(file, "{{{\nnot json\n");
		expect(run(file)).toBeNull();
	});

	it("exits 0 and says nothing with no session_id", () => {
		const res = runGuardCli({
			stdin: "{}",
			cwd: dir,
			env: { ...process.env, WFC_REPO_ROOT: dir },
		});
		expect(res.status).toBe(0);
		expect(res.stdout.trim()).toBe("");
	});
});

describe("the two checks the injected rule also states", () => {
	it("catches a bold or titled option name", () => {
		const text = GOOD.replace(
			"(B) No expiry at all",
			"(B) **No expiry** at all",
		);
		expect(run(transcriptWith(text))?.reason).toContain(
			"option (B) gives the option a bold or titled name",
		);
	});

	it("leaves bold alone inside an option's prose (mantahostels#1722)", () => {
		const text = GOOD.replace(
			"(B) No expiry at all",
			"(B) No expiry at all, which preserves the **Outstanding:** ritual",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("quotes the offending line, not the first sharing its letter (mantahostels#1722)", () => {
		const text = GOOD.replace(
			"(B) No expiry at all",
			"(B) No expiry at all\n\n(B) **Titled** twin",
		);
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("(B) opens `(B) **Titled** twin");
	});

	it("catches a recommendation that names no letter", () => {
		const text = GOOD.replace("➡️ (A).", "➡️ Twelve months.");
		expect(run(transcriptWith(text))?.reason).toContain(
			"its recommendation does not name an option by its letter",
		);
	});

	it("accepts a recommendation that names its letter in a sentence", () => {
		const text = GOOD.replace(
			"➡️ (A).",
			"➡️ Go with (A), unless the season data shifts.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("does not demand a letter when there are no lettered options to name", () => {
		const reason =
			run(transcriptWith("❓ **Q1** - **X**: pick one.\n\n➡️ Whatever."))
				?.reason ?? "";
		expect(reason).not.toContain("does not name an option by its letter");
	});
});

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

describe("a result: that is still waiting on the founder (mantahostels#822)", () => {
	const offer =
		"Assessed the three CLIs. shellcheck is the one worth adding.\n\n" +
		"result: three CLIs assessed, shellcheck recommended.\n\n" +
		"Say the word and I'll add shellcheck plus the wiring.";

	it("blocks the message that motivated it, quoting its offer and pointing to needs input:", () => {
		const reason = runInJob(transcriptWith(offer))?.reason ?? "";
		expect(reason).toContain("say the word");
		expect(reason).toContain("needs input:");
	});

	it("does not fire in an interactive session, which has no status line", () => {
		expect(run(transcriptWith(offer))).toBeNull();
	});

	it("allows a completion that offers nothing back", () => {
		const text =
			"Landed the fix, ran the suite green and pushed it.\n\n" +
			"result: shellcheck wired into npm run lint, suite green.";
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("allows an approval-seeking message that claims no result", () => {
		const text =
			"Assessed the three CLIs. Shall I add shellcheck?\n\n" +
			"needs input: whether to add it.";
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("reads result: only on a line of its own", () => {
		const text =
			"The result: nothing worth adding. Say the word and I'll stop there.\n\n" +
			"needs input: whether to stop there.";
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it.each([
		["Shall I wire it in?", "shall i"],
		["Want me to wire it in?", "want me to"],
		["Would you like me to wire it in?", "would you like me to"],
		["Let me know if you want the wiring too.", "let me know if"],
		["I'll add the wiring if you want it.", "i'll … if you"],
		["The change is pending approval.", "pending approval"],
		["I'm ready to add the wiring.", "ready to"],
		["I can add the wiring if you'd like.", "if you'd like"],
	])("catches %j", (phrase, gist) => {
		const text = `result: assessed.\n\n${phrase}`;
		expect(runInJob(transcriptWith(text))?.reason ?? "").toContain(gist);
	});

	it("leaves a bare 'ready to' about the work alone", () => {
		const text = "result: the branch is ready to merge, suite green.";
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("says how to clear it", () => {
		const reason = runInJob(transcriptWith(offer))?.reason ?? "";
		expect(reason).toContain("needs input:");
		expect(reason).toContain("result:");
	});

	it("reports all four defects in one block, charging each counter (mantahostels#2786)", () => {
		const text =
			GOOD.replace(`${GOOD_B} `, "") +
			"\n\nresult: expiry options priced.\n\nSay the word and I'll implement (A).";
		const transcript = transcriptWith(text);
		const phrases = [
			"carries no Confidence line",
			"nothing but a human will wake this session",
			"say the word",
			"and then keeps going",
		];
		for (let i = 0; i < 3; i++) {
			const reason = runInJob(transcript)?.reason ?? "";
			for (const phrase of phrases) expect(reason).toContain(phrase);
		}
		expect(runInJob(transcript)).toBeNull();
	});
});

describe("an offer of work beyond the delivered task (mantahostels#2445)", () => {
	const nextTicket =
		"Landed the fix, suite green, pushed.\n\n" +
		"result: #2401 closed, the root-scratch warn now latches once a session.\n\n" +
		"Want me to take #2403 next?";

	it("leads with deleting the offer, not with switching marker", () => {
		const reason = runInJob(transcriptWith(nextTicket))?.reason ?? "";
		expect(reason).toContain("want me to");
		expect(reason).toContain("offers to take on the next ticket");
		expect(reason).toContain("Do NOT switch to `needs input:`");
		expect(reason).toContain("`/pick-next`'s call");
		expect(reason.indexOf("delete the")).toBeLessThan(
			reason.indexOf("Switch to `needs input:`"),
		);
	});

	it("keeps the escape's other half — dropping the result: line", () => {
		const reason = runInJob(transcriptWith(nextTicket))?.reason ?? "";
		expect(reason).toContain("dropping the `result:` line");
	});

	it("catches an offer naming a command rather than a number", () => {
		const text =
			"result: map charted.\n\nShall I run /wayfinder on it from here?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("offers to take on the next ticket");
	});

	it("catches an offer naming the next unit of work in words", () => {
		const text =
			"result: #2401 closed.\n\nLet me know if you want the next ticket opened.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("offers to take on the next ticket");
	});

	it("reads a slash command only where one can start, never inside a path", () => {
		const text =
			"result: findings landed.\n\n" +
			"They sit in docs/agents/triage-labels.md — want me to fold them in?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("keeps the original refusal where a blocking ask sits alongside", () => {
		const text =
			"result: assessed.\n\nShall I use the wider timeout?\n\n" +
			"Separately, want me to take #2403 next?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("names every gist when all of them are next-work offers", () => {
		const text =
			"result: #2401 closed.\n\nWant me to take #2403 next? " +
			"Shall I open #2404 as well?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("want me to");
		expect(reason).toContain("shall i");
	});

	it("gives the same advice when its own refusal is pasted back", () => {
		const emitted = runInJob(transcriptWith(nextTicket))?.reason ?? "";
		const reason =
			runInJob(transcriptWith(`Blocked earlier with:\n\n${emitted}`))?.reason ??
			"";
		expect(reason).not.toContain("still asks the founder for approval");
	});

	it("leaves an offer about the delivered task on the original refusal", () => {
		const text =
			"result: three CLIs assessed, shellcheck recommended.\n\n" +
			"Say the word and I'll add shellcheck plus the wiring.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("wants the offer and the ticket in one sentence, not merely one message", () => {
		const text =
			"result: #2401 closed, suite green.\n\n" +
			"Say the word and I'll add the wiring too.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("splits on a full stop too, not only on a line break", () => {
		const text =
			"result: #2401 closed, suite green. Say the word and I'll add the wiring.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("does not fire in an interactive session", () => {
		expect(run(transcriptWith(nextTicket))).toBeNull();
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

describe("it leaves proof that it ran (mantahostels#872)", () => {
	const readRecords = () => {
		const file = path.join(
			recordsDir(dir),
			`.hook-ran-guard-priced-options-${sid}`,
		);
		if (!fs.existsSync(file)) return [];
		return fs
			.readFileSync(file, "utf8")
			.split("\n")
			.filter((l) => l.trim())
			.map((l) => JSON.parse(l));
	};

	const readLastRecord = () => readRecords()[readRecords().length - 1] ?? null;

	it("records a turn it allowed", () => {
		expect(run(transcriptWith(GOOD))).toBeNull();
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "message" });
	});

	it("records a turn it blocked, without touching the block counter's job", () => {
		expect(run(transcriptWith("❓ **Q1** - **X**: pick one."))?.decision).toBe(
			"block",
		);
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "message" });
		expect(
			fs.readFileSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
				"utf8",
			),
		).toBe("1\n");
	});

	it("records an empty message", () => {
		const file = path.join(dir, `${sid}.jsonl`);
		fs.writeFileSync(
			file,
			`${JSON.stringify({ type: "user", message: { content: "ask" } })}\n`,
		);
		expect(run(file)).toBeNull();
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "empty-message" });
	});

	it("records a missing transcript", () => {
		run(path.join(dir, "absent.jsonl"));
		expect(readRecords()).toHaveLength(1);
		expect(readLastRecord()).toMatchObject({ outcome: "no-transcript" });
	});

	it("records every invocation, not only the blocking ones", () => {
		const good = transcriptWith(GOOD);
		run(good);
		run(good);
		run(good);
		expect(readRecords()).toHaveLength(3);
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.priced-options-nagged-${sid}`),
			),
		).toBe(false);
	});

	it("names the route the message came from", () => {
		run(transcriptWith(GOOD));
		expect(readLastRecord()).toMatchObject({
			source: "transcript",
			payloadLen: null,
		});
		expect(readLastRecord()?.transcriptLen).toBeGreaterThan(0);
	});

	it("takes the text off the payload when the harness supplies it", () => {
		runWithMessage(GOOD);
		expect(readLastRecord()).toMatchObject({
			outcome: "message",
			source: "payload",
			payloadLen: GOOD.length,
			transcriptLen: null,
		});
	});

	it("still blocks when the record cannot be written", () => {
		fs.mkdirSync(
			path.join(recordsDir(dir), `.hook-ran-guard-priced-options-${sid}`),
			{ recursive: true },
		);
		expect(run(transcriptWith("❓ **Q1** - **X**: pick one."))?.decision).toBe(
			"block",
		);
	});
});

describe("it judges the text the payload carries (mantahostels#1273)", () => {
	it("allows a well-formed round read off the payload alone", () => {
		expect(runWithMessage(GOOD)).toBeNull();
	});

	it("blocks a defective one, naming the question and the way out", () => {
		const found = runWithMessage("❓ **Q1** - **X**: pick one.");
		expect(found?.decision).toBe("block");
		expect(found?.reason).toContain("Q1:");
	});

	it("blocks a finished background job whose report carries no marker (mantahostels#1254)", () => {
		const found = runInJobWithMessage(
			"Built the fix and pushed it. Suite green, 4,636 pass.",
		);
		expect(found?.decision).toBe("block");
		expect(found?.reason).toMatch(/result:|needs input:/);
	});
});

describe("the relation between the options (mantahostels#1037)", () => {
	const noRelation = GOOD.split("\n")
		.filter((l) => !l.startsWith("Relation:"))
		.join("\n");

	it("blocks a round that states no relation between its options", () => {
		const reason = run(transcriptWith(noRelation))?.reason ?? "";
		expect(reason).toContain("Q1: it states no relation between its options");
	});

	it("leaves a single-option round alone, there being no relation to state", () => {
		const text = `❓ **Q1** - **Expiry**: Ship the twelve-month expiry?

(A) Yes
Confidence: ${priced(LIKELY_TOP)}. Matches the season.

➡️ (A).`;
		const reason = run(transcriptWith(text))?.reason ?? "";
		expect(reason).not.toContain("states no relation");
	});

	it("accepts options declared independent, so combinable options need no contortion", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: independent — (A) and (B) touch different files and either, both or neither is takeable.\n\n➡️ (A) and (B) together.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts a mixed declaration naming both a conflict and a combination", () => {
		const text = `❓ **Q1** - **Selection**: Which improvements now?

(A) Order the tail by write-set size
Confidence: 62% (55% - 70%). The ordering is the part sessions get wrong.

(B) Replace the picker with a skill
Confidence: 55% (40% - 68%). #102 says either shape is cheaply reversible.

(C) Print the frontier count
Confidence: ${priced(LIKELY_TOP)}. One line, no dependency on the other two.

Relation: (C) is orthogonal to both; (A) and (B) conflict on where the ordering lives.

➡️ (A) and (C) together, (B) held.`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("still blocks a bare Relation: with nothing after it", () => {
		const text = noRelation.replace("➡️ (A).", "Relation:\n\n➡️ (A).");
		expect(run(transcriptWith(text))?.reason).toContain(
			"it states no relation between its options",
		);
	});

	it("takes a relation line on presence alone, contentless or not", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: see the discussion above.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts mantahostels#1505's cross-question reference", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: (B) is takeable under any Q1 answer, though under Q1 (D) it lands later.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("takes a three-option relation naming no option", () => {
		const text = `❓ **Q1** - **Selection**: Which improvements now?

(A) Order the tail by write-set size
Confidence: 62% (55% - 70%). The ordering is what sessions get wrong.

(B) Replace the picker with a skill
Confidence: 55% (40% - 68%). #102 says either shape is cheaply reversible.

(C) Print the frontier count
Confidence: ${priced(LIKELY_TOP)}. One line, no dependency on the other two.

Relation: these conflict.

**Why not (C):** a frontier count nobody reads is not worth the week.

➡️ (A).`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("lets two options declare a conflict without naming the pair, there being one pair", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: mutually exclusive — one expiry date can be shipped.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts the relations that are neither conflict nor independence (mantahostels#1037 review)", () => {
		for (const line of [
			"Relation: (A) and (B) can both be taken.",
			"Relation: (A) subsumes (B).",
			"Relation: (B) is only worth doing after (A) ships.",
			"Relation: (A) and (B) overlap on the digest step but neither blocks the other.",
		]) {
			const text = noRelation.replace("➡️ (A).", `${line}\n\n➡️ (A).`);
			expect(run(transcriptWith(text)), line).toBeNull();
		}
	});

	it("accepts a three-option conflict declared over all of them at once", () => {
		const text = `❓ **Q1** - **Selection**: Which improvement now?

(A) Order the tail by write-set size
Confidence: ${priced(LIKELY_TOP)}. The ordering is what sessions get wrong.

(B) Replace the picker with a skill
Confidence: ${priced(10)}. #102 says either shape is cheaply reversible.

(C) Print the frontier count
Confidence: ${priced(100 - LIKELY_TOP - 10)}. One line, no dependency on the other two.

Relation: all three are mutually exclusive — one of them ships this week.

**Why not (C):** a frontier count nobody reads is not worth the week.

➡️ (A).`;
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("accepts a conflict declared over all of the options at once", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: all the options are mutually exclusive — one expiry date can be shipped.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("takes a relation line naming an option the question does not offer", () => {
		const text = noRelation.replace(
			"➡️ (A).",
			"Relation: (A) and (D) conflict on the expiry date.\n\n➡️ (A).",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});

	it("names the line it wants by its opening word", () => {
		const reason = run(transcriptWith(noRelation))?.reason ?? "";
		expect(reason).toContain("opening `Relation:`");
	});

	it("does not read a relation line from the next question's block", () => {
		const text = `${noRelation}\n\n❓ **Q2** - **Owner**: who?\n\n(A) Me\nConfidence: ${priced(LIKELY_TOP)}. I have the context.\n\n(B) You\nConfidence: 25% (15% - 35%). You have the access.\n\nRelation: (A) and (B) conflict on who holds the token.\nBlocked: only you hold the deploy token.\nRecurrence: none — searched closed issues for the deploy token.\n\n➡️ (A).`;
		const search = buildBashCall(
			"gh search issues --state closed 'deploy token'",
			"t-search",
			{ timestamp: "2026-11-26T11:00:00Z" },
		);
		const reason = run(transcriptWith(text, [search]))?.reason ?? "";
		expect(reason).toContain("Q1: it states no relation");
		expect(reason).not.toContain("Q2:");
	});
});

describe("rivals' figures are one probability split (#38)", () => {
	const round = (
		a: number,
		b: number,
		relation: string,
	) => `❓ **Q1** - **Expiry period**: How long should a reward code stay redeemable?

(A) Twelve months from issue
Confidence: ${a}% (${a - 8}% - ${a + 8}%). Matches the booking season most members return in.

(B) No expiry at all
Confidence: ${b}% (${b - 8}% - ${b + 8}%). Simplest to explain, but leaves an open liability.

Relation: ${relation}

➡️ (A).`;

	it("blocks rivals whose figures do not sum to 100, naming the sum they reach", () => {
		const reason =
			run(transcriptWith(round(72, 20, "rivals — one expiry rule.")))?.reason ??
			"";
		expect(reason).toContain(
			"declares the options rivals, but their figures sum to 92%",
		);
	});

	it("blocks an over-100 split declared mutually exclusive, quoting the sum", () => {
		const reason =
			run(transcriptWith(round(70, 40, "mutually exclusive.")))?.reason ?? "";
		expect(reason).toContain("sum to 110%");
	});

	it("allows rivals summing to 100, and within five of it", () => {
		expect(
			run(
				transcriptWith(
					round(LIKELY_TOP, 100 - LIKELY_TOP, "rivals — one expiry rule."),
				),
			),
		).toBeNull();
		expect(
			run(
				transcriptWith(
					round(LIKELY_TOP, 96 - LIKELY_TOP, "rivals — one expiry rule."),
				),
			),
		).toBeNull();
	});

	it("does not sum options declared combinable", () => {
		expect(
			run(
				transcriptWith(
					round(LIKELY_TOP, 60, "independent, so any combination is takeable."),
				),
			),
		).toBeNull();
	});

	it("does not sum a relation that names a combinable pair beside a rival one", () => {
		expect(
			run(
				transcriptWith(
					round(
						LIKELY_TOP,
						60,
						"rivals on the date; either combines with the reminder email.",
					),
				),
			),
		).toBeNull();
	});

	it("does not sum a relation that never declares rivals", () => {
		expect(
			run(
				transcriptWith(
					round(
						LIKELY_TOP,
						10,
						"(A) and (B) conflict on the expiry date itself.",
					),
				),
			),
		).toBeNull();
	});

	it("does not sum where an option is declared unknowable", () => {
		const text = round(LIKELY_TOP, 10, "rivals — one expiry rule.").replace(
			"Confidence: 10% (2% - 18%). Simplest to explain, but leaves an open liability.",
			"Unknowable: no member data on expiry yet.",
		);
		expect(run(transcriptWith(text))).toBeNull();
	});
});
