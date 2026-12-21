// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { sweepMarkers } from "./lib/arbiter-testkit.ts";
import {
	append,
	BOTH,
	CLOSE,
	COMBINABLE,
	closeLog,
	config,
	counter,
	dir,
	expectOnlyThePass,
	file,
	founder,
	NEITHER,
	type Opt,
	OVERLAP_ONLY,
	REPRICED,
	readKinds,
	readLogLines,
	recordFile,
	round,
	sid,
	stop,
	TITLED,
	toolCallAt,
	UNMEASURED,
	write,
} from "./lib/close-rivals-testkit.ts";
import { withUnloadable } from "./lib/priced-options-testkit.ts";
import { failOpenLog, LATER } from "./lib/transcript-testkit.ts";

describe("the close-check log (#1101)", () => {
	beforeEach(() => write(founder()));

	const pairOf = (opts: Opt[]) => {
		const [top, runnerUp] = opts.map(([letter, price]) => {
			const [figure, low, high] = (price.match(/\d+/g) ?? []).map(Number);
			return { letter, figure, low, high };
		});
		return { top, runnerUp };
	};

	it("logs a first-sight refusal with every field and the cap slot it used", () => {
		expect(stop(round(BOTH))).toContain(CLOSE);
		expect(stop(round(OVERLAP_ONLY, { n: 2 }))).toContain(CLOSE);
		expect(readLogLines()).toEqual([
			{
				at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
				session: sid,
				repo: path.basename(dir),
				round: "1",
				kind: "refused",
				pair: pairOf(BOTH),
				slot: 1,
				trigger: "both",
			},
			expect.objectContaining({
				round: "2",
				kind: "refused",
				pair: pairOf(OVERLAP_ONLY),
				slot: 2,
				trigger: "close",
			}),
		]);
	});

	it("logs which test caught a first-sight refusal", () => {
		stop(
			round(
				[
					["A", "60% (50% - 70%)"],
					["B", "30% (20% - 40%)"],
				],
				{ relation: COMBINABLE },
			),
		);
		expect(readLogLines()).toEqual([
			expect.objectContaining({ kind: "refused", trigger: "low-top" }),
		]);
	});

	it("logs a re-price refusal with its slot and the figures it was re-sent at", () => {
		stop(round(BOTH));
		expect(stop(round(NEITHER))).toContain(REPRICED);
		expect(readLogLines()[1]).toEqual(
			expect.objectContaining({
				round: "1",
				kind: "refused-reprice",
				pair: pairOf(NEITHER),
				slot: 2,
			}),
		);
	});

	it("logs a refused question let through, with the tool calls since and the pair as refused", () => {
		stop(round(BOTH));
		append(toolCallAt(Date.now() + LATER));
		expect(stop(round(NEITHER))).toBe("");
		expect(readLogLines()[1]).toEqual({
			at: expect.any(String),
			session: sid,
			repo: path.basename(dir),
			round: "1",
			kind: "passed-after-refusal",
			pair: pairOf(NEITHER),
			toolCalls: 1,
			refusedPair: pairOf(BOTH),
			stillClose: false,
			rungs: { rulings: 0, web: 0, subagent: 0 },
			flipped: false,
			citesNewFact: false,
		});
		expectOnlyThePass();
		expect(readKinds()).toEqual(["refused", "passed-after-refusal"]);
	});

	it("reads a re-send's new citation from its Checked: paragraph, not its option lines alone (#4945)", () => {
		stop(round(BOTH));
		append(toolCallAt(Date.now() + LATER));
		expect(
			stop(round(NEITHER, { extra: "Checked: #4945 counts 31 re-sends." })),
		).toBe("");
		expect(readLogLines()[1]).toEqual(
			expect.objectContaining({ citesNewFact: true }),
		);
	});

	it("reads a re-send's new citation from a Checked: paragraph above its marker (#4945)", () => {
		stop(round(BOTH));
		append(toolCallAt(Date.now() + LATER));
		expect(
			stop(`Checked: #4945 counts 31 re-sends.\n\n${round(NEITHER)}`),
		).toBe("");
		expect(readLogLines()[1]).toEqual(
			expect.objectContaining({ citesNewFact: true }),
		);
	});

	it("logs a refused question re-sent untooled as still close, at zero tool calls", () => {
		stop(round(BOTH));
		expect(stop(round(BOTH, { extra: UNMEASURED }))).toBe("");
		expect(readLogLines()[1]).toEqual(
			expect.objectContaining({ toolCalls: 0, stillClose: true }),
		);
	});

	it("logs null tool calls where the transcript cannot say", () => {
		stop(round(BOTH));
		fs.rmSync(file);
		expect(stop(round(NEITHER))).toBe("");
		expect(readLogLines()[1]).toEqual(
			expect.objectContaining({
				kind: "passed-after-refusal",
				toolCalls: null,
			}),
		);
	});

	it("logs a pass only at the Stop that lets the question through", () => {
		stop(round(BOTH));
		append(toolCallAt(Date.now() + LATER));
		expect(stop(`${round(BOTH)}\n\n${TITLED.replace("Q1", "Q2")}`)).toContain(
			"bold or titled name",
		);
		expect(readKinds()).toEqual(["refused"]);
		expect(stop(round(BOTH))).toBe("");
		expect(readKinds()).toEqual(["refused", "passed-after-refusal"]);
	});

	it("logs a refused question the passing send leaves out, having re-sent it on a blocked one", () => {
		stop(round(BOTH));
		append(toolCallAt(Date.now() + LATER));
		expect(stop(`${round(NEITHER)}\n\n${round(BOTH, { n: 2 })}`)).toContain(
			"Q2:",
		);
		append(toolCallAt(Date.now() + 120_000));
		expect(stop(round(NEITHER, { n: 2 }))).toBe("");
		expect(readLogLines().map((line) => [line.round, line.kind])).toEqual([
			["1", "refused"],
			["2", "refused"],
			["2", "passed-after-refusal"],
			["1", "passed-after-refusal"],
		]);
		expect(readLogLines()[3]).toEqual(
			expect.objectContaining({
				pair: null,
				toolCalls: 2,
				refusedPair: pairOf(BOTH),
				stillClose: null,
			}),
		);
	});

	it("logs the close question the spent cap lets through", () => {
		for (let n = 1; n <= 3; n++) stop(round(BOTH, { n }));
		expect(stop(round(BOTH, { n: 4 }))).toBe("");
		expect(
			readLogLines().map((line) => [line.round, line.kind, line.slot]),
		).toEqual([
			["1", "refused", 1],
			["2", "refused", 2],
			["3", "refused", 3],
			["4", "passed-at-cap", undefined],
			["3", "passed-after-refusal", undefined],
			["2", "passed-after-refusal", undefined],
			["1", "passed-after-refusal", undefined],
		]);
		expect(readLogLines()[3]).toEqual(
			expect.objectContaining({ pair: pairOf(BOTH), trigger: "both" }),
		);
	});

	it("logs a caught question passed on an unreadable record", () => {
		fs.mkdirSync(recordFile(), { recursive: true });
		expect(stop(round(BOTH))).toBe("");
		expect(readLogLines()).toEqual([
			expect.objectContaining({
				round: "1",
				kind: "passed-unreadable",
				pair: pairOf(BOTH),
				trigger: "both",
			}),
		]);
	});

	it("logs nothing for a question that is not close", () => {
		expect(stop(round(NEITHER))).toBe("");
		expect(fs.existsSync(closeLog(dir))).toBe(false);
	});

	it("keeps its decision where the log will not take a write, and logs that", () => {
		fs.mkdirSync(closeLog(dir), { recursive: true });
		expect(stop(round(BOTH))).toContain(CLOSE);
		expect(counter(".close-rivals-nagged-")).toBe(1);
		expect(failOpenLog(config)).toContain(
			"log .close-check-log.jsonl would not be written",
		);
		expect(stop(round(BOTH))).toBe("");
	});

	it("keeps its decision, logging one fail-open line, where refusal-log will not load (#1747)", () => {
		withUnloadable("refusal-log", () => {
			expect(stop(round(BOTH))).toContain(CLOSE);
		});
		expect(
			failOpenLog(config).match(
				/log \.close-check-log\.jsonl would not be written/g,
			),
		).toHaveLength(1);
	});

	it("is named outside every swept marker family", () => {
		expect(sweepMarkers([path.basename(closeLog(dir))])).toEqual([]);
	});
});
