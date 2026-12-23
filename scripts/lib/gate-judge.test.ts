// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GhRun } from "./basis-cited-read.js";
import {
	judgedBasisFaults,
	readGateWrite,
	WRITE_BOUND_MS,
} from "./gate-judge.js";
import {
	callLogPath,
	FALLBACK_LEAD,
	installJudgeFake,
	type JudgeFakePlan,
	judgeServe,
	LAUNCHED_BOUND_MS,
	MODEL_LEAD,
	OVERRIDE_LEAD,
	OVERRIDE_LINE,
	OVERRIDE_REASON,
	readJudgeCalls,
} from "./gate-judge-fake.ts";
import { answerCited, GH_LOGGED_OUT, ghServe } from "./gh-fake.ts";
import {
	type CitedFixture,
	installGhRoutesGraphql,
	stubGhRoutes,
} from "./gh-stub.ts";
import { basisFaults, basisRefusal } from "./issue-gate.js";
import { readJsonl } from "./jsonl.js";

const routesGraphql = installGhRoutesGraphql();

const judgeFake = installJudgeFake();

type Plan = Exclude<JudgeFakePlan, { hang: true }>;

let dir = "";
let log = "";
let prompts: string[] = [];

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-judge-"));
	fs.mkdirSync(path.join(dir, ".claude"));
	log = path.join(dir, "calls.jsonl");
	prompts = [];
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function judge(
	body: string,
	plan: Plan,
	opts: { own?: number; before?: string } = {},
) {
	return judgedBasisFaults(body, {
		...opts,
		judge: judgeServe(plan, prompts),
	});
}

function launch(
	body: string,
	plan: JudgeFakePlan,
	opts: { own?: number; before?: string; boundMs?: number } = {},
	extraEnv: Record<string, string> = {},
) {
	const env = {
		...process.env,
		CLAUDE_CONFIG_DIR: path.join(dir, ".claude"),
		CLAUDE_PROJECT_DIR: dir,
		WFC_CLAUDE_CONFIG_A: path.join(dir, ".claude"),
		WFC_CLAUDE_CONFIG_B: path.join(dir, ".claude2"),
		WFC_CLAUDE_CONFIG_C: path.join(dir, ".claude3"),
		WFC_CLAUDE_BIN: judgeFake.write(path.join(dir, "claude"), log, plan),
		...extraEnv,
	};
	return judgedBasisFaults(body, { boundMs: LAUNCHED_BOUND_MS, ...opts, env });
}

const buildReading = (
	waits: Record<string, unknown>[] = [],
	bases: Record<string, unknown>[] = [],
) => ({ reading: { waits, bases } });

const buildWait = (
	sentence: string,
	window: string,
	basisNamesWindow = false,
) => ({
	sentence,
	on: "data",
	window,
	basisNamesWindow,
});

const WAIT = "Re-measure once those records hold 500 ticks.";
const NOTHING = buildReading();

describe("a judged wait", () => {
	it("in a body with no basis is a missing-basis fault, marked as the model's, through the real launcher", () => {
		const r = launch(
			`Build it.\n\n${WAIT}\n`,
			buildReading([buildWait(WAIT, "500 ticks")]),
		);
		expect(r.faults).toEqual([
			{ kind: "no-basis", text: WAIT, by: "model", on: "data" },
		]);
		expect(r.fallback).toBeNull();
		expect(readJudgeCalls(log).map((c) => c.stdin)).toEqual([
			expect.stringContaining(WAIT),
		]);
	});

	it("whose window the basis does not name is an unnamed-window fault", () => {
		const body = `${WAIT}\n\n**Gate basis:** 12 ticks an hour (#7), so 90 ticks a shift.\n`;
		const r = judge(
			body,
			buildReading(
				[buildWait(WAIT, "500 ticks")],
				[
					{
						basis: "12 ticks an hour (#7), so 90 ticks a shift.",
						class: "derived",
					},
				],
			),
		);
		expect(r.faults).toEqual([
			{ kind: "unnamed-window", text: "500 ticks", by: "model", on: "data" },
		]);
	});

	it("whose window the basis names raises nothing", () => {
		const body = `${WAIT}\n\n**Gate basis:** 500 ticks is two shifts at the 250 a shift #7 measured.\n`;
		const r = judge(
			body,
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[
					{
						basis: "500 ticks is two shifts at the 250 a shift #7 measured.",
						class: "derived",
					},
				],
			),
		);
		expect(r.faults).toEqual([]);
	});
});

describe("a ticked criterion", () => {
	const ticked = `- [x] ${WAIT}`;
	const empty = `- [ ] ${WAIT}`;
	const found = buildReading([buildWait(empty, "500 ticks")]);

	it.each([
		["empty", empty],
		["ticked", ticked],
	])(
		"reaches the model with its box empty, and its wait is a fault quoted as the body has it, from a reply that quotes it %s (#8522)",
		(_, sentence) => {
			const r = judge(
				`${ticked}\n`,
				buildReading([buildWait(sentence, "500 ticks")]),
			);
			expect(prompts.join("")).toContain(`\n${empty}\n`);
			expect(r.faults).toEqual([
				{ kind: "no-basis", text: ticked, by: "model", on: "data" },
			]);
		},
	);

	it.each([
		["ticks it", empty, ticked],
		["reopens it", ticked, empty],
		["leaves it ticked", ticked, ticked],
	])("raises nothing on an edit that %s (#8522)", (_, before, after) => {
		const r = judge(`${after}\n`, found, { before: `${before}\n` });
		expect(r.faults).toEqual([]);
	});
});

describe("a judged basis", () => {
	const body = (basis: string) => `${WAIT}\n\n**Gate basis:** ${basis}\n`;
	const judged = (basis: string, cls: string, own?: number) =>
		judge(
			body(basis),
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[{ basis, class: cls }],
			),
			{ own },
		).faults;

	it.each(["restated", "asserted"])(
		"classed %s is a no-warrant fault",
		(cls) => {
			const basis = "the ticket asks for 500 ticks.";
			expect(judged(basis, cls)).toEqual([
				{ kind: "no-warrant", text: basis, cited: [], by: "model", class: cls },
			]);
		},
	);

	it("classed derived raises nothing", () => {
		expect(
			judged("250 ticks a shift (#7), so 500 is two shifts.", "derived"),
		).toEqual([]);
	});

	it("classed inherited raises nothing where it cites another issue", () => {
		expect(judged("the 500 ticks #7 ruled.", "inherited", 12)).toEqual([]);
	});

	it("classed inherited is a no-warrant fault where it cites only its own number", () => {
		const basis = "the 500 ticks #12 asks for.";
		expect(judged(basis, "inherited", 12)).toEqual([
			{
				kind: "no-warrant",
				text: basis,
				cited: [],
				by: "model",
				class: "inherited",
			},
		]);
	});

	it("is quoted whole where the model quotes part of it, marker and all", () => {
		const basis = "the ticket asks for 500 ticks.";
		const r = judge(
			body(basis),
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[{ basis: "**Gate basis:** the ticket asks", class: "restated" }],
			),
		);
		expect(r.faults).toEqual([
			{
				kind: "no-warrant",
				text: basis,
				cited: [],
				by: "model",
				class: "restated",
			},
		]);
		expect(r.dropped).toBe(0);
	});
});

describe("a quote the body does not hold as its own words is dropped", () => {
	it.each([
		[
			"one that is no substring of the body",
			`Build it.\n\n${WAIT}\n`,
			`${WAIT} (a wait)`,
		],
		["one inside a fence", `Example:\n\n\`\`\`\n${WAIT}\n\`\`\`\n`, WAIT],
		["one inside a code span", `Write \`${WAIT}\` to see it refused.\n`, WAIT],
		[
			"one that runs from prose into a fence",
			`Example:\n\n\`\`\`\n${WAIT}\n\`\`\`\n`,
			`Example:\n\n\`\`\`\n${WAIT}`,
		],
		[
			"one whose window sits in a code span",
			"A session may write `500 ticks` and see the gate refuse it.\n",
			"A session may write `500 ticks` and see the gate refuse it.",
		],
	])("drops %s", (_, body, quote) => {
		const r = judge(body, buildReading([buildWait(quote, "500 ticks")]));
		expect(r.faults).toEqual([]);
		expect(r.dropped).toBe(1);
		expect(r.fallback).toBeNull();
	});

	it("keeps a sentence that only ends on a code span", () => {
		const sentence = "Re-measure once 500 ticks are in `ticks.jsonl`";
		const r = judge(
			`${sentence}\n`,
			buildReading([buildWait(sentence, "500 ticks")]),
		);
		expect(r.faults).toEqual([
			{ kind: "no-basis", text: sentence, by: "model", on: "data" },
		]);
		expect(r.dropped).toBe(0);
	});

	it("drops a basis quote two basis lines hold", () => {
		const r = judge(
			`${WAIT}\n\n**Gate basis:** the ticket asks for 500 ticks.\n\n**Gate basis:** the ticket asks for 500 ticks, twice over.\n`,
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[{ basis: "the ticket asks", class: "restated" }],
			),
		);
		expect(r.faults).toEqual([]);
		expect(r.dropped).toBe(1);
	});

	it("drops a basis quote no live basis line holds", () => {
		const r = judge(
			`${WAIT}\n\n**Gate basis:** 250 ticks a shift (#7), so 500 is two shifts.\n`,
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[{ basis: "a round figure", class: "asserted" }],
			),
		);
		expect(r.faults).toEqual([]);
		expect(r.dropped).toBe(1);
	});
});

describe("the patterns stay the floor", () => {
	const PatternWait = "Read the counters a week after landing.";

	it("a pattern fault stands when the model finds nothing", () => {
		const r = judge(PatternWait, NOTHING);
		expect(r.faults).toEqual([
			{ kind: "no-basis", text: "a week after", by: "patterns" },
		]);
		expect(r.fallback).toBeNull();
	});

	it("a wait both readings find is raised once, as the patterns'", () => {
		const r = judge(
			PatternWait,
			buildReading([buildWait(PatternWait, "a week")]),
		);
		expect(r.faults).toEqual([
			{ kind: "no-basis", text: "a week after", by: "patterns" },
		]);
	});

	it("carries the model's faults beside the patterns'", () => {
		const r = judge(
			`${PatternWait}\n\n${WAIT}\n`,
			buildReading([buildWait(WAIT, "500 ticks")]),
		);
		expect(r.faults).toEqual([
			{ kind: "no-basis", text: "a week after", by: "patterns" },
			{ kind: "no-basis", text: WAIT, by: "model", on: "data" },
		]);
	});
});

describe("a failed call leaves the pattern faults alone, with a reason", () => {
	const Body = `Read the counters a week after landing.\n\n${WAIT}\n`;
	const Patterns = [{ kind: "no-basis", text: "a week after", by: "patterns" }];

	it("falls back when the routing file that names its model cannot be read", () => {
		vi.stubEnv("WFC_MODEL_ROUTING", path.join(dir, "absent.json"));
		const r = launch(Body, NOTHING);
		vi.unstubAllEnvs();
		expect(r.fallback).toContain("the judge was not launched");
		expect(r.faults).toEqual(Patterns);
	});

	it.each<[string, Plan, string]>([
		["a non-zero exit", { exit: 3 }, "the judge exited 3"],
		[
			"a usage refusal, no launch refusal (#7589)",
			{ exit: 2 },
			"the judge exited 2",
		],
		[
			"a reply that is not JSON",
			{ stdout: "Sorry, I cannot." },
			"was not JSON",
		],
		[
			"a reply that fails the schema",
			{ reading: { waits: [{ sentence: WAIT, on: "a hunch" }], bases: [] } },
			"did not fit its schema",
		],
		[
			"a reply with no reading",
			{ stdout: JSON.stringify({ type: "result" }) },
			"did not fit its schema",
		],
		[
			"a call the harness reports failed",
			{
				stdout: JSON.stringify({
					type: "result",
					is_error: true,
					result: "Usage limit reached",
				}),
			},
			"the judge's call failed: Usage limit reached",
		],
	])("falls back on %s", (_, plan, why) => {
		const r = judge(Body, plan);
		expect(r.faults).toEqual(Patterns);
		expect(r.fallback).toContain(why);
		expect(r.reading).toBeNull();
	});

	it("falls back on a hang past the bound", () => {
		const r = launch(Body, { hang: true }, { boundMs: 500 });
		expect(r.faults).toEqual(Patterns);
		expect(r.fallback).toBe("the judge did not answer within 0.5 s");
	});

	it("a write's bound plus a 5 s launcher grace ends inside the guard's hook limit", () => {
		const hooks = JSON.parse(
			fs.readFileSync(
				path.join(__dirname, "..", "..", "hooks", "hooks.json"),
				"utf8",
			),
		);
		const limitMs = hooks.hooks.PreToolUse[0].hooks[0].timeout * 1000;
		expect(WRITE_BOUND_MS + 5000).toBeLessThan(limitMs);
	});

	it("a launch that would not bill the subscription, launching nothing", () => {
		const r = launch(
			Body,
			buildReading([buildWait(WAIT, "500 ticks")]),
			{},
			{ ANTHROPIC_API_KEY: "k" },
		);
		expect(r.faults).toEqual(Patterns);
		expect(r.fallback).toContain("the launch was refused");
		expect(r.fallback).toContain("ANTHROPIC_API_KEY is set");
		expect(readJudgeCalls(log)).toEqual([]);
	});
});

describe("an edit", () => {
	const Old = `Some context.\n\n${WAIT}\n`;
	const model = [{ kind: "no-basis", text: WAIT, by: "model", on: "data" }];

	it("that leaves a judged wait untouched raises nothing for it", () => {
		const r = judge(
			`Some new context.\n\n${WAIT}\n`,
			buildReading([buildWait(WAIT, "500 ticks")]),
			{
				before: Old,
			},
		);
		expect(r.faults).toEqual([]);
	});

	it("that rewrites the wait raises it", () => {
		const rewritten = "Re-measure once those records hold 900 ticks.";
		const r = judge(
			`Some context.\n\n${rewritten}\n`,
			buildReading([buildWait(rewritten, "900 ticks")]),
			{ before: Old },
		);
		expect(r.faults).toEqual([
			{ kind: "no-basis", text: rewritten, by: "model", on: "data" },
		]);
	});

	it("that rewrites the wait around the window it had raises it", () => {
		const basis = "**Gate basis:** 12 ticks an hour (#7), so 90 ticks a shift.";
		const rewritten = "Hold the release until those records hold 500 ticks.";
		const r = judge(
			`${rewritten}\n\n${basis}\n`,
			buildReading([buildWait(rewritten, "500 ticks")]),
			{ before: `${WAIT}\n\n${basis}\n` },
		);
		expect(r.faults).toEqual([
			{ kind: "unnamed-window", text: "500 ticks", by: "model", on: "data" },
		]);
	});

	it("that brings a wait out of a fence raises it", () => {
		const r = judge(`${WAIT}\n`, buildReading([buildWait(WAIT, "500 ticks")]), {
			before: `\`\`\`\n${WAIT}\n\`\`\`\n`,
		});
		expect(r.faults).toEqual(model);
	});

	it("that rewrites a basis raises it, and holds one left as it was", () => {
		const before = `${WAIT}\n\n**Gate basis:** the ticket asks for 500 ticks.\n`;
		const cls = (basis: string) =>
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[{ basis, class: "restated" }],
			);
		expect(
			judge(`Edited.\n\n${before}`, cls("the ticket asks for 500 ticks."), {
				before,
			}).faults,
		).toEqual([]);
		const after = `${WAIT}\n\n**Gate basis:** the body sets 500 ticks.\n`;
		expect(
			judge(after, cls("the body sets 500 ticks."), { before }).faults,
		).toEqual([
			{
				kind: "no-warrant",
				text: "the body sets 500 ticks.",
				cited: [],
				by: "model",
				class: "restated",
			},
		]);
	});

	it("that moves a gate judges the basis under it afresh", () => {
		const basis = "**Gate basis:** 500 ticks, the count #7 set.";
		const before = `**Gated until:** 2026-11-20\n${basis}\n\n${WAIT}\n`;
		const after = `**Gated until:** 2026-11-27\n${basis}\n\n${WAIT}\n`;
		const r = judge(
			after,
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[{ basis: "500 ticks, the count #7 set.", class: "asserted" }],
			),
			{ before },
		);
		expect(basisFaults(after)).toEqual([]);
		expect(r.faults).toEqual([
			{
				kind: "no-warrant",
				text: "500 ticks, the count #7 set.",
				cited: [],
				by: "model",
				class: "asserted",
			},
		]);
	});

	it("never sends the body before it to the model", () => {
		judge("The new body.\n", NOTHING, { before: "The old body, kept back.\n" });
		const [prompt] = prompts;
		expect(prompt).toContain("The new body.");
		expect(prompt).not.toContain("kept back");
	});

	it("with no body before it is judged whole", () => {
		expect(
			judge(Old, buildReading([buildWait(WAIT, "500 ticks")])).faults,
		).toEqual(model);
	});
});

describe("the edit rule, one for both readings (#5080)", () => {
	const Read = "Read it a week after it lands.";
	const Derived =
		"**Gate basis:** a week: baseline 27/449 attempts (6.0%, `jq`); pass = 0 refusals in 69 attempts a week";
	const Modelled = "Wait a week before starting.";

	it("refuses deleting the basis under an old wait, as a create would", () => {
		const modelled = judge(
			`${Modelled}\n`,
			buildReading([buildWait(Modelled, "a week")]),
			{ before: `${Modelled}\n\n${Derived}\n` },
		);
		expect(modelled.faults).toEqual([
			{ kind: "no-basis", text: Modelled, by: "model", on: "data" },
		]);
		expect(
			judge(`${Read}\n`, NOTHING, { before: `${Read}\n\n${Derived}\n` }).faults,
		).toEqual([{ kind: "no-basis", text: "a week after", by: "patterns" }]);
	});

	it("holds an old wait's window where the edit adds a basis beside it, and refuses a window it adds (#823)", () => {
		const unnamed = "12 ticks an hour (#7), so 90 ticks a shift.";
		expect(
			judge(
				`${WAIT}\n\n**Gate basis:** ${unnamed}\n`,
				buildReading(
					[buildWait(WAIT, "500 ticks")],
					[{ basis: unnamed, class: "derived" }],
				),
				{ before: `${WAIT}\n` },
			).faults,
		).toEqual([]);
		const before = `${Read}\n\n${Derived}\n`;
		expect(judge(`${before}\nnote\n`, NOTHING, { before }).faults).toEqual([]);
		expect(
			judge(`${before}\nRe-check it 2 months later.\n`, NOTHING, { before })
				.faults,
		).toEqual([{ kind: "unnamed-window", text: "2 months", by: "patterns" }]);
	});

	it("holds a wait by its whole sentence, so one repeating an old wait's phrase is new on the patterns alone", () => {
		const old = "Re-check it 2 months later.\n";
		const r = judge(
			`${old}Re-check the payments 2 months later.\n`,
			{ exit: 3 },
			{
				before: old,
			},
		);
		expect(r.fallback).toContain("the judge exited 3");
		expect(r.faults).toEqual([
			{ kind: "no-basis", text: "2 months later", by: "patterns" },
		]);
	});

	it("refuses an old unwarranted basis once the edit writes the first window it owes a warrant for", () => {
		const before = "Build it.\n**Gate basis:** the body sets a week";
		expect(judge(`${before}\n${Read}`, NOTHING, { before }).faults).toEqual([
			{
				kind: "no-warrant",
				text: "the body sets a week",
				cited: [],
				by: "patterns",
			},
		]);
	});

	it("counts a gate line whose date moved as added", () => {
		const old = "**Gated until:** 2026-10-05 — x\nafter a week live";
		expect(judge(`${old}\nnote`, NOTHING, { before: old }).faults).toEqual([]);
		expect(
			judge(old.replace("10-05", "10-12"), NOTHING, { before: old }).faults,
		).toEqual([
			{
				kind: "no-basis",
				text: "**Gated until:** 2026-10-12 — x",
				by: "patterns",
			},
		]);
	});

	it("holds an untouched legacy basis, and judges a rewritten one or any under a moved or added gate", () => {
		const fault = (text: string) => [
			{ kind: "no-warrant", text, cited: [], by: "patterns" },
		];
		const legacy =
			"**Gated until:** 2099-01-01 — a week after it lands\n**Gate basis:** the body sets a week";
		expect(
			judge(`${legacy}\nnote`, NOTHING, { before: legacy }).faults,
		).toEqual([]);
		expect(
			judge(legacy.replace("the body sets", "the ticket asks for"), NOTHING, {
				before: legacy,
			}).faults,
		).toEqual(fault("the ticket asks for a week"));
		expect(
			judge(legacy.replace("the body sets", "#12 ruled"), NOTHING, {
				before: legacy,
			}).faults,
		).toEqual([]);
		expect(
			judge(legacy.replace("2099-01-01", "2099-02-01"), NOTHING, {
				before: legacy,
			}).faults,
		).toEqual(fault("the body sets a week"));
		const prose = `${Read}\n**Gate basis:** the body sets a week`;
		expect(
			judge(`**Gated until:** 2099-01-01 — x\n${prose}`, NOTHING, {
				before: prose,
			}).faults,
		).toEqual(fault("the body sets a week"));
	});

	it("judges a basis whose text is a window the old body wrote", () => {
		const bare =
			"**Gated until:** 2099-01-01 — a week after it lands\n**Gate basis:** a week";
		const fault = [
			{ kind: "no-warrant", text: "a week", cited: [], by: "patterns" },
		];
		expect(
			judge(bare.replace("2099-01-01", "2099-02-01"), NOTHING, { before: bare })
				.faults,
		).toEqual(fault);
		const cited = `${Read}\n**Gate basis:** #12 ruled a week`;
		expect(
			judge(cited.replace("#12 ruled a week", "a week"), NOTHING, {
				before: cited,
			}).faults,
		).toEqual(fault);
	});
});

describe("a write route's reading", () => {
	const write = (
		body: string,
		plan: Plan,
		opts: { before?: string; own?: number; leftMs?: number } = {},
		extraEnv: Record<string, string> = {},
	) =>
		readGateWrite(
			body,
			{
				route: "file-issue",
				...opts,
				env: { ...process.env, WFC_GATE_JUDGE: "", ...extraEnv },
			},
			{ judge: judgeServe(plan, prompts) },
		);
	const Gate = "**Gated until:** 2026-10-05 — a week live";
	const PatternSays = [
		"with no `**Gate basis:**` line",
		"line does not name",
		"carries no warrant",
		"carry no warrant",
	];

	const Found = buildReading([buildWait(WAIT, "500 ticks")]);
	it("gives a model fault, a pattern fault, an override and a fallback text the review can count apart", () => {
		const model = write(`${WAIT}\n`, Found).refusal ?? "";
		const pattern = write(`${Gate}\n`, NOTHING).refusal ?? "";
		const fallback = write(`${WAIT}\n`, { exit: 1 }).advice;
		const override = write(`${WAIT}\n${OVERRIDE_LINE}\n`, Found).advice;
		const leads = {
			model: MODEL_LEAD,
			fallback: FALLBACK_LEAD,
			override: OVERRIDE_LEAD,
		};
		const texts = { model, pattern, fallback, override };
		for (const [name, text] of Object.entries(texts)) {
			for (const [lead, says] of Object.entries(leads))
				expect(text.includes(says), `${name} carries ${lead}`).toBe(
					lead === name,
				);
			expect(
				PatternSays.some((says) => text.includes(says)),
				`${name} carries a pattern fault`,
			).toBe(name === "pattern");
		}
		expect(pattern).toContain("as the wording patterns read it");
	});

	it("refuses a model fault, quoting it, naming its question, the template and the override", () => {
		const r = write(`Build it.\n\n${WAIT}\n`, Found);
		expect(r.advice).toBe("");
		const refusal = r.refusal ?? "";
		expect(refusal.startsWith(`${MODEL_LEAD}:`)).toBe(true);
		expect(refusal).toContain(`"${WAIT}" makes work wait on data accumulating`);
		expect(refusal).toContain("question 1:");
		expect(refusal).toContain("The line's template: `**Gate basis:**");
		expect(refusal).toContain(
			"write a live body line `**Gate judge override:** <why the reading is wrong>`",
		);
	});

	it("refuses a basis the model reads as asserted, naming question 2", () => {
		const r = write(
			`${WAIT}\n**Gate basis:** 500 ticks is plenty\n`,
			buildReading(
				[buildWait(WAIT, "500 ticks", true)],
				[{ basis: "500 ticks is plenty", class: "asserted" }],
			),
		);
		expect(r.refusal).toContain(
			'the basis "500 ticks is plenty" reads as asserted',
		);
		expect(r.refusal).toContain("question 2:");
	});

	it("says what the model read for each wait and basis class it faults", () => {
		const Q1 =
			"(question 1: does this body make work wait on time passing or on data accumulating?)";
		const Q2 =
			"(question 2: does each `**Gate basis:**` line derive its window from a count or a measured figure with a source?)";
		const timeWait = { ...buildWait(WAIT, "500 ticks"), on: "time" };
		const cases: [string, ReturnType<typeof buildReading>, string[]][] = [
			[
				`${WAIT}\n`,
				buildReading([timeWait]),
				[
					`- "${WAIT}" makes work wait on time passing, and the body gives it no basis ${Q1}`,
				],
			],
			[
				`${WAIT}\n`,
				buildReading([buildWait(WAIT, "500 ticks")]),
				[
					`- "${WAIT}" makes work wait on data accumulating, and the body gives it no basis ${Q1}`,
				],
			],
			[
				`${WAIT}\n**Gate basis:** 12 ticks an hour (#7), so 90 ticks a shift.\n`,
				buildReading(
					[buildWait(WAIT, "500 ticks")],
					[
						{
							basis: "12 ticks an hour (#7), so 90 ticks a shift.",
							class: "derived",
						},
					],
				),
				[
					`- "500 ticks" is a window the model read as a wait on data accumulating, and no basis names it ${Q1}`,
				],
			],
			[
				`${WAIT}\n**Gate basis:** the ticket asks\n`,
				buildReading(
					[timeWait],
					[{ basis: "the ticket asks", class: "restated" }],
				),
				[
					`- "500 ticks" is a window the model read as a wait on time passing, and no basis names it ${Q1}`,
					`- the basis "the ticket asks" reads as restated, repeating the window or its own ticket's ask ${Q2}`,
				],
			],
			[
				`${WAIT}\n**Gate basis:** the window the spec set\n`,
				buildReading(
					[buildWait(WAIT, "500 ticks", true)],
					[{ basis: "the window the spec set", class: "inherited" }],
				),
				[
					`- the basis "the window the spec set" reads as inherited, taking its window from elsewhere while citing no issue but its own ${Q2}`,
				],
			],
			[
				`${WAIT}\n**Gate basis:** 500 ticks is plenty\n`,
				buildReading(
					[buildWait(WAIT, "500 ticks", true)],
					[{ basis: "500 ticks is plenty", class: "asserted" }],
				),
				[
					`- the basis "500 ticks is plenty" reads as asserted, giving a reason with no figure behind it ${Q2}`,
				],
			],
		];
		for (const [body, reading, lines] of cases)
			expect(write(body, reading).refusal?.split("\n")).toEqual(
				expect.arrayContaining(lines),
			);
	});

	it("refuses on both readings in one message, the pattern faults first", () => {
		const r = write(`${Gate}\n\n${WAIT}\n`, Found);
		expect(r.advice).toBe("");
		expect(
			r.refusal?.startsWith(
				`${basisRefusal(basisFaults(`${Gate}\n`), "the wording patterns")}\n\nIt also carries ${MODEL_LEAD}:`,
			),
		).toBe(true);
		expect(r.refusal).toContain(
			`"${WAIT}" makes work wait on data accumulating`,
		);
	});

	it("lets an override with a reason clear the model's faults, saying it was honoured", () => {
		const r = write(`${WAIT}\n${OVERRIDE_LINE}\n`, Found);
		expect(r.refusal).toBeNull();
		expect(r.advice).toContain(`${OVERRIDE_LEAD} ("${OVERRIDE_REASON}")`);
		expect(r.advice).toContain(
			`"${WAIT}" makes work wait on data accumulating`,
		);
	});

	it("clears nothing with an empty override, or one quoted in a fence", () => {
		const empty = write(`${WAIT}\n**Gate judge override:**\n`, Found);
		expect(empty.refusal).toContain(MODEL_LEAD);
		expect(empty.refusal).toContain("gives no reason, so it clears nothing");
		const fenced = write(
			`${WAIT}\n\n\`\`\`\n${OVERRIDE_LINE}\n\`\`\`\n`,
			Found,
		);
		expect(fenced.refusal).toContain(MODEL_LEAD);
		expect(fenced.advice).toBe("");
	});

	it("clears no pattern fault with an override", () => {
		const r = write(`${Gate}\n\n${WAIT}\n${OVERRIDE_LINE}\n`, Found);
		expect(r.refusal).toContain("as the wording patterns read it");
		expect(r.refusal).not.toContain(`It also carries ${MODEL_LEAD}`);
		expect(r.refusal).toContain(OVERRIDE_LEAD);
	});

	it("never refuses on a fallback, an override present or not", () => {
		for (const body of [`${WAIT}\n`, `${WAIT}\n**Gate judge override:**\n`]) {
			const r = write(body, { exit: 1 });
			expect(r.refusal).toBeNull();
			expect(r.advice).toContain(FALLBACK_LEAD);
		}
	});

	it("falls back without a call where too little of the bound is left", () => {
		const r = write(`${WAIT}\n`, buildReading([buildWait(WAIT, "500 ticks")]), {
			leftMs: 1000,
		});
		expect(r.advice).toContain(
			`${FALLBACK_LEAD} (too little of the hook's time was left for it)`,
		);
		expect(prompts).toEqual([]);
	});

	it("appends one record a call to the log", () => {
		fs.rmSync(callLogPath(), { force: true });
		write(`${WAIT}\n`, buildReading([buildWait(WAIT, "500 ticks")]), {
			own: 12,
		});
		write(`${WAIT}\n`, { exit: 3 });
		write(`${WAIT}\n${OVERRIDE_LINE}\n`, Found);
		expect(readJsonl(callLogPath())?.rows).toEqual([
			expect.objectContaining({
				route: "file-issue",
				issue: 12,
				patterns: [],
				model: [{ kind: "no-basis", text: WAIT, on: "data" }],
				fallback: null,
				override: null,
			}),
			expect.objectContaining({ model: [], fallback: "the judge exited 3" }),
			expect.objectContaining({ override: OVERRIDE_REASON }),
		]);
	});

	it("names each fault kind it refuses on, once, from both readings (#6483)", () => {
		expect(write(`${Gate}\n\n${WAIT}\n`, Found).kinds).toEqual(["no-basis"]);
		expect(write(`${WAIT}\n${OVERRIDE_LINE}\n`, Found).kinds).toEqual([]);
	});

	describe("a date gate against the moment its event is there (#8429)", () => {
		const Credit = "the credit ends 9 Jan 2027 07:59 UTC";
		const Basis = "**Gate basis:** the credit's own end date (#6222)";
		const buildGate = (day: string) =>
			`**Gated until:** ${day} — ${Credit}\n${Basis}\n`;
		const Opening =
			"This gate opens at 2027-01-08T16:00Z (2027-01-09 00:00 Bali time).";
		const buildArrival = (at: string | null) => ({
			reading: {
				waits: [],
				bases: [],
				arrival: { at, words: at === null ? "" : Credit },
			},
		});
		const Early = buildArrival("2027-01-09T07:59Z");

		it("refuses a date that opens first, naming both moments and the first date late enough", () => {
			const r = write(buildGate("2027-01-09"), Early);
			expect(r.kinds).toEqual(["early-lapse"]);
			expect(r.refusal).toContain(
				`opens at 2027-01-08T16:00Z (2027-01-09 00:00 Bali time), before what it waits for is there at 2027-01-09T07:59Z (2027-01-09 15:59 Bali time), read from "${Credit}"; the first date late enough is 2027-01-10`,
			);
			expect(write(buildGate("2027-01-10"), Early).refusal).toBeNull();
		});

		it("passes a moment equal to the opening one, printing that moment", () => {
			expect(
				write(buildGate("2027-01-09"), buildArrival("2027-01-08T16:00Z")),
			).toEqual({ refusal: null, advice: Opening, kinds: [] });
		});

		it("names the date itself where the event lands on a Bali midnight", () => {
			expect(
				write(buildGate("2027-01-08"), buildArrival("2027-01-08T16:00Z"))
					.refusal,
			).toContain("the first date late enough is 2027-01-09,");
		});

		it("passes a gate no moment was read for, printing its opening", () => {
			expect(write(buildGate("2027-01-09"), buildArrival(null)).advice).toBe(
				Opening,
			);
		});

		it("is cleared by the override, which still prints the opening", () => {
			const r = write(`${buildGate("2027-01-09")}${OVERRIDE_LINE}\n`, Early);
			expect(r.refusal).toBeNull();
			expect(r.advice).toContain(OVERRIDE_LEAD);
			expect(r.advice).toContain(Opening);
		});

		it("passes on a failed call, printing the opening", () => {
			const r = write(buildGate("2027-01-09"), { exit: 3 });
			expect(r.refusal).toBeNull();
			expect(r.advice).toContain(FALLBACK_LEAD);
			expect(r.advice).toContain(Opening);
		});

		it.each(["9 Jan 2027", "2027-01-09T07:59+08:00", "2027-02-30T07:59Z"])(
			"takes the moment %s as a reply outside the schema",
			(at) => {
				expect(
					write(buildGate("2027-01-09"), buildArrival(at)).advice,
				).toContain(
					`${FALLBACK_LEAD} (the judge's reply did not fit its schema)`,
				);
			},
		);

		it("judges an edit only where it adds or changes the gate or its basis", () => {
			const before = buildGate("2027-01-09");
			expect(write(`${before}\nA note.\n`, Early, { before })).toEqual({
				refusal: null,
				advice: "",
				kinds: [],
			});
			expect(
				write(before.replace("own end", "printed end"), Early, { before })
					.kinds,
			).toEqual(["early-lapse"]);
			expect(write(before, Early, { before: "A note.\n" }).kinds).toEqual([
				"early-lapse",
			]);
		});

		it("says nothing of a body with no dated gate", () => {
			expect(write("Build it.\n", Early)).toEqual({
				refusal: null,
				advice: "",
				kinds: [],
			});
		});
	});

	it("calls no model for an edit that changes nothing, nor with the judge off", () => {
		expect(write(`${WAIT}\n`, NOTHING, { before: `${WAIT}\n` })).toEqual({
			refusal: null,
			advice: "",
			kinds: [],
		});
		expect(write(`${Gate}\n`, NOTHING, {}, { WFC_GATE_JUDGE: "off" })).toEqual({
			refusal: basisRefusal(basisFaults(`${Gate}\n`), "the wording patterns"),
			advice: "",
			kinds: ["no-basis"],
		});
		expect(prompts).toEqual([]);
	});

	it("reads the body with the judge switched off outside a test worker", () => {
		const r = write(
			`${WAIT}\n`,
			buildReading([buildWait(WAIT, "500 ticks")]),
			{},
			{ WFC_GATE_JUDGE: "off", VITEST_WORKER_ID: "" },
		);
		expect(r.refusal).toContain(MODEL_LEAD);
		expect(prompts).toHaveLength(1);
	});
});

describe("a write route words the cited follow (#5007)", () => {
	const Week = "**Gated until:** 2099-01-01 — a week after it lands";
	const cites = (basis: string) => `${Week}\n**Gate basis:** ${basis}\n`;
	let ghCalls: string[][] = [];

	beforeEach(() => {
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, tracker: "o/r" }),
		);
		ghCalls = [];
	});
	afterEach(() => vi.unstubAllEnvs());

	const serving =
		(cited: Record<string, Record<number, CitedFixture>>) =>
		(args: string[]) => {
			ghCalls.push(args);
			return ghServe(answerCited(args, cited))(args);
		};
	const graphqlCalls = () =>
		ghCalls.filter(([cmd, sub]) => cmd === "api" && sub === "graphql").length;
	const write = (
		body: string,
		cited: GhRun | undefined,
		opts: { before?: string; own?: number; leftMs?: number } = {},
	) =>
		readGateWrite(
			body,
			{
				route: "file-issue",
				...opts,
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: dir,
					WFC_GATE_CITED: "",
					WFC_GATE_JUDGE: "off",
				},
			},
			{ cited },
		);

	it("refuses a basis whose cited issue has no basis, quoting it, naming the issue and its reason, then the rule, through the gh stub", () => {
		const ghLog = path.join(dir, "gh.log");
		vi.stubEnv(
			"WFC_GH",
			stubGhRoutes(
				dir,
				{},
				{
					log: ghLog,
					cited: { "o/r": { 4884: { body: "A baseline, read over 24 h." } } },
					graphql: routesGraphql(),
				},
			).gh,
		);
		const r = write(cites("#4884 read the baseline over a week"), undefined);
		expect(r.refusal).toContain(
			'"#4884 read the baseline over a week" (it cites #4884, which has no `**Gate basis:**` line), which carries no warrant, as the wording patterns read it.',
		);
		expect(r.refusal).toContain("Rule: ");
		expect(
			fs
				.readFileSync(ghLog, "utf8")
				.split("\n")
				.filter((l) => l.startsWith("api graphql")),
		).toHaveLength(1);
	});

	it("words a cited question round it cannot find", () => {
		const cited = serving({ "o/r": { 1556: { body: "x" } } });
		expect(
			write(cites("a week is #1556 Q9 (A)'s ruling"), cited).refusal,
		).toContain("(it cites #1556 Q9, where that question round is not found)");
	});

	it("judges on form, with one note naming the unread issues, where the read fails", () => {
		const r = write(cites("#12 and #13 set a week"), ghServe(GH_LOGGED_OUT));
		expect(r.refusal).toBeNull();
		expect(
			r.advice.startsWith("The issues a basis cites were not read ("),
		).toBe(true);
		expect(r.advice).toContain(
			"): #12, #13, so a basis whose only warrant is one of them was judged on its form alone.",
		);
	});

	it("judges on form, with the same note, where too little of the write's bound is left for the cited read", () => {
		const r = write(
			cites("#12 set a week"),
			serving({ "o/r": { 12: { body: "x" } } }),
			{
				leftMs: 1000,
			},
		);
		expect(r.refusal).toBeNull();
		expect(r.advice).toBe(
			`The issues a basis cites were not read (too little of the hook's time was left for it): #12, so a basis whose only warrant is one of them was judged on its form alone.\n\nThis gate opens at 2098-12-31T16:00Z (2099-01-01 00:00 Bali time).`,
		);
		expect(graphqlCalls()).toBe(0);
	});

	it("follows no basis an edit leaves untouched, and every basis on a re-gate or rewrite", () => {
		const cited = serving({ "o/r": { 12: { body: "x" } } });
		const legacy = cites("#12 set a week");
		expect(
			write(`${legacy}\nnote\n`, cited, { before: legacy, own: 1 }),
		).toEqual({
			refusal: null,
			advice: "",
			kinds: [],
		});
		expect(graphqlCalls()).toBe(0);
		const Says = "(it cites #12, which has no `**Gate basis:**` line)";
		for (const after of [
			legacy.replace("2099-01-01", "2099-02-01"),
			legacy.replace("set a week", "set the week, a week"),
		])
			expect(write(after, cited, { before: legacy, own: 1 }).refusal).toContain(
				Says,
			);
		expect(graphqlCalls()).toBe(2);
	});

	it("logs the cited issues, their verdicts, the read's wall time and any fallback", () => {
		fs.rmSync(callLogPath(), { force: true });
		const r = readGateWrite(
			cites("#12 set a week"),
			{
				route: "file-issue",
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: dir,
					WFC_GATE_CITED: "",
					WFC_GATE_JUDGE: "",
				},
			},
			{
				judge: judgeServe(NOTHING, prompts),
				cited: serving({ "o/r": { 12: { body: "x" } } }),
			},
		);
		expect(r.refusal).toContain(
			"(it cites #12, which has no `**Gate basis:**` line)",
		);
		const [row] = readJsonl(callLogPath())?.rows ?? [];
		expect(row).toEqual(
			expect.objectContaining({
				cited: [
					{
						basis: "#12 set a week",
						cited: [
							{
								ref: "#12",
								key: "o/r#12",
								repo: "o/r",
								number: 12,
								verdict: "no-basis",
							},
						],
					},
				],
				citedMs: expect.any(Number),
				citedFallback: null,
			}),
		);
	});
});
