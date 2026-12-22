// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLOSE_GAP } from "./lib/close-rivals.js";
import { recordsDir } from "./lib/hook-record.js";
import { markersDir } from "./lib/marker-root.js";
import {
	GOOD,
	GOOD_B,
	LIKELY_TOP,
	priced,
} from "./lib/priced-options-guard-testkit.ts";
import {
	dir,
	pricedOptionsSandbox,
	run,
	runGuard,
	runGuardCli,
	runInJobWithMessage,
	runWithMessage,
	sid,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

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
