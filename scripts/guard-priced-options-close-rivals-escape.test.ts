// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	append,
	BOTH,
	buildSkillBody,
	CLOSE,
	config,
	dir,
	founder,
	GAP_ONLY,
	NEITHER,
	notification,
	REPRICED,
	recordFile,
	round,
	stampAfter,
	stop,
	stopFeedback,
	toolCallAt,
	toolResult,
	UNMEASURED,
	write,
} from "./lib/close-rivals-testkit.ts";
import { failOpenLog, LATER } from "./lib/transcript-testkit.ts";

describe("the escape lines", () => {
	const checked = "Checked: read the config; both ship it";

	it.each([
		["Checked:", checked],
		["Unmeasured:", UNMEASURED],
		["both", `${checked}\n\n${UNMEASURED}`],
		["neither", ""],
	])("refuses a first-sight question carrying %s (#1061)", (_name, line) => {
		write(founder());
		expect(stop(round(BOTH, { extra: line }))).toContain(CLOSE);
	});

	it.each([
		["Checked: added", "", checked],
		["Unmeasured: added", "", UNMEASURED],
		["no line, unchanged", "", ""],
		["the same line, unchanged", checked, checked],
		["a changed line", checked, "Checked: ran the probe; A wins on load"],
	])(
		"passes the same question's next send, %s, with no tool call since",
		(_name, first, second) => {
			write(founder());
			expect(stop(round(BOTH, { extra: first }))).toContain(CLOSE);
			expect(stop(round(BOTH, { extra: second }))).toBe("");
		},
	);

	it("passes the same question's next send after a tool call", () => {
		write(founder());
		expect(stop(round(BOTH))).toContain(CLOSE);
		append(toolCallAt(Date.now() + LATER));
		expect(stop(round(BOTH, { extra: UNMEASURED }))).toBe("");
	});

	it("passes an escape line resent unchanged from the send it was refused on", () => {
		write(founder());
		fs.mkdirSync(path.dirname(recordFile()), { recursive: true });
		fs.writeFileSync(
			recordFile(),
			JSON.stringify({
				at: Date.now(),
				questions: [
					{
						number: "1",
						bands: [
							{ letter: "A", figure: 55, low: 45, high: 65 },
							{ letter: "B", figure: 45, low: 35, high: 55 },
						],
						escape: "checked: read the config; both ship it",
					},
				],
			}),
		);
		expect(stop(round(BOTH, { extra: checked }))).toBe("");
	});

	it("passes an escape resent with only its spacing changed", () => {
		write(founder());
		fs.mkdirSync(path.dirname(recordFile()), { recursive: true });
		fs.writeFileSync(
			recordFile(),
			JSON.stringify({
				at: Date.now(),
				questions: [
					{
						number: "1",
						bands: [
							{ letter: "A", figure: 55, low: 45, high: 65 },
							{ letter: "B", figure: 45, low: 35, high: 55 },
						],
						escape: "checked: read the config; both ship it",
					},
				],
			}),
		);
		expect(
			stop(
				round(BOTH, { extra: "**Checked:**   read the config;  both ship it" }),
			),
		).toBe("");
	});

	it.each([
		["a task notification", notification],
		["a Stop block's feedback", stopFeedback],
		["a skill's expanded body", buildSkillBody],
		["a tool result", toolResult],
	])("does not read %s as the founder speaking", (_name, rec) => {
		write(founder());
		expect(stop(round(BOTH))).toContain(CLOSE);
		stampAfter(Date.now() + 90_000);
		append(rec());
		expect(stop(round(NEITHER))).toContain(REPRICED);
	});

	it.each(["Checked:", "**Checked:**", "Unmeasured:   ", "**Unmeasured:**"])(
		"refuses an escape line with nothing after its colon: %j",
		(line) => {
			write(founder());
			expect(stop(round(BOTH, { extra: line }))).toContain(CLOSE);
		},
	);

	it.each([
		"**Unmeasured:** the founder's taste, because nothing measures it",
		"**Unmeasured**: the founder's taste, because nothing measures it",
		"unmeasured: the founder's taste, because nothing measures it",
	])("refuses a first sight whatever the label's form: %j", (line) => {
		write(founder());
		expect(stop(round(BOTH, { extra: line }))).toContain(CLOSE);
	});

	it("refuses a first sight with the line anywhere in the flagged block", () => {
		write(founder());
		const m = round(BOTH).replace(
			"Relation:",
			"Unmeasured: the founder's taste, because nothing measures it\n\nRelation:",
		);
		expect(stop(m)).toContain(CLOSE);
	});

	it("refuses each close question of a round, escape line or not, naming each with its rival bands", () => {
		write(founder());
		const q1 = round(BOTH, {
			extra: "Unmeasured: the founder's taste, because nothing measures it",
		});
		const q2 = round(GAP_ONLY, { n: 2 });
		const reason = stop(`${q1}\n\n${q2}`);
		expect(reason).toContain(
			"Q1: (A) 55% (45% - 65%) against (B) 45% (35% - 55%)",
		);
		expect(reason).toContain(
			"Q2: (A) 62% (58% - 66%) against (B) 38% (34% - 42%)",
		);
	});

	it("reads no transcript to refuse a first sight", () => {
		const gone = { transcript: path.join(dir, "gone.jsonl") };
		expect(stop(round(BOTH, { extra: checked }), gone)).toContain(CLOSE);
		expect(failOpenLog(config)).not.toContain("close-rivals");
	});
});
