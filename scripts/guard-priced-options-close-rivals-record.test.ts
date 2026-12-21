// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { sweepMarkers } from "./lib/arbiter-testkit.ts";
import {
	append,
	BOTH,
	CLOSE,
	config,
	file,
	founder,
	GAP_ONLY,
	NEITHER,
	REPRICED,
	recordFile,
	round,
	stop,
	toolCallAt,
	UNMEASURED,
	write,
} from "./lib/close-rivals-testkit.ts";
import { failOpenLog, LATER } from "./lib/transcript-testkit.ts";

describe("the refusal record", () => {
	beforeEach(() => write(founder()));

	it("is written to the markers directory, swept, and keeps each question's own refusal time across refusals", () => {
		stop(round(BOTH));
		const first = JSON.parse(fs.readFileSync(recordFile(), "utf8"));
		expect(first.questions).toEqual([
			{
				number: "1",
				bands: [
					{ letter: "A", figure: 55, low: 45, high: 65 },
					{ letter: "B", figure: 45, low: 35, high: 55 },
				],
				refusedAt: expect.any(Number),
				cites: [],
			},
		]);
		expect(typeof first.at).toBe("number");
		append(toolCallAt(Date.now() + LATER));
		stop(round(GAP_ONLY, { n: 2 }));
		const second = JSON.parse(fs.readFileSync(recordFile(), "utf8"));
		expect(
			second.questions.map((q: { number: string; refusedAt: number }) => [
				q.number,
				q.refusedAt === first.questions[0].refusedAt,
			]),
		).toEqual([
			["2", false],
			["1", true],
		]);
		const record = path.basename(recordFile());
		expect(sweepMarkers([record])).toEqual([record]);
	});

	const q1AndQ2 = `${round(BOTH)}\n\n${round(BOTH, { n: 2 })}`;
	const both = () => expect(stop(q1AndQ2)).toContain(CLOSE);

	it("keeps a question the refused turn did not re-send, until a tool call", () => {
		both();
		expect(stop(round(NEITHER))).toContain(REPRICED);
		expect(stop(round(NEITHER, { n: 2 }))).toContain(REPRICED);
	});

	it("keeps a question the refused turn did not re-send after a tool call, as already refused (#1061)", () => {
		both();
		append(toolCallAt(Date.now() + LATER));
		const reason = stop(`${round(GAP_ONLY)}\n\n${round(BOTH, { n: 3 })}`);
		expect(reason).toContain("Q3:");
		expect(reason).not.toContain("Q1:");
		expect(
			stop(`${round(NEITHER, { n: 2 })}\n\n${round(BOTH, { n: 3 })}`),
		).toBe("");
	});

	it("reads a record written before #1098, each question refused at the record's own time", () => {
		const at = Date.now() - 120_000;
		fs.writeFileSync(
			recordFile(),
			JSON.stringify({
				at,
				questions: [
					{
						number: "1",
						bands: [
							{ letter: "A", figure: 55, low: 45, high: 65 },
							{ letter: "B", figure: 45, low: 35, high: 55 },
						],
					},
				],
			}),
		);
		expect(stop(round(NEITHER))).toContain(REPRICED);
		append(toolCallAt(at + LATER));
		expect(stop(round(NEITHER))).toBe("");
	});

	it("keeps an already-refused question recorded when another question blocks its turn", () => {
		expect(stop(round(BOTH))).toContain("Q1:");
		const reason = stop(q1AndQ2);
		expect(reason).toContain("Q2:");
		expect(reason).not.toContain("Q1:");
		expect(stop(q1AndQ2)).toBe("");
	});

	it.each([
		["malformed", () => fs.writeFileSync(recordFile(), "{not json")],
		[
			"holding a band with no figure",
			() =>
				fs.writeFileSync(
					recordFile(),
					JSON.stringify({
						at: Date.now(),
						questions: [{ number: "1", bands: [{ letter: "A" }] }],
					}),
				),
		],
		[
			"holding a question that is no object",
			() =>
				fs.writeFileSync(
					recordFile(),
					JSON.stringify({ at: Date.now(), questions: [null] }),
				),
		],
		[
			"carrying no questions",
			() => fs.writeFileSync(recordFile(), JSON.stringify({ at: Date.now() })),
		],
		[
			"unreadable",
			() => {
				fs.rmSync(recordFile(), { recursive: true, force: true });
				fs.mkdirSync(recordFile());
			},
		],
	])("fails open where it is %s, and logs it", (_name, spoil) => {
		stop(round(BOTH));
		spoil();
		expect(stop(round(BOTH, { extra: UNMEASURED }))).toBe("");
		spoil();
		expect(stop(round(NEITHER))).toBe("");
		spoil();
		expect(stop(round(BOTH, { n: 2 }))).toBe("");
		expect(failOpenLog(config)).toContain(
			"re-price allowed, caught question passed",
		);
	});

	it("fails open where the transcript cannot say, and logs it", () => {
		stop(round(BOTH));
		fs.rmSync(file);
		expect(stop(round(NEITHER))).toBe("");
		expect(failOpenLog(config)).toContain("re-price allowed");
	});
});
