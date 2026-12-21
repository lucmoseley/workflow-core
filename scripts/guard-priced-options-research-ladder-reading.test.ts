// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { markersDir } from "./lib/marker-root.js";
import {
	append,
	bash,
	CLEAR_ROUND,
	CLOSE,
	CLOSE_ROUND,
	closeLog,
	dir,
	file,
	QUALIFYING,
	refuseOnce,
	sid,
	stop,
} from "./lib/research-ladder-testkit.ts";

describe("what a passed re-send logs for the reading (#2010)", () => {
	const clearRound = (top: "A" | "B", why: string) =>
		"❓ **Q1** — Which?\n\nRelation: rivals for one slot\n\n" +
		`(A) option A\nConfidence: ${top === "A" ? 85 : 15}% (${top === "A" ? "80% - 90%" : "10% - 20%"}). ${why}\n\n` +
		`(B) option B\nConfidence: ${top === "B" ? 85 : 15}% (${top === "B" ? "80% - 90%" : "10% - 20%"}). ${why}\n\n➡ (${top}).`;
	const passed = () => closeLog().at(-1);

	it("logs each rung's qualifying calls, the top letter kept and no new citation", () => {
		refuseOnce();
		append(
			QUALIFYING.rulings,
			bash('gh issue list --state all --search "retry"'),
			QUALIFYING.web,
			QUALIFYING.subagent,
		);
		expect(stop(CLOSE_ROUND)).toBe("");
		expect(passed()).toMatchObject({
			kind: "passed-after-refusal",
			rungs: { rulings: 2, web: 1, subagent: 1 },
			flipped: false,
			citesNewFact: false,
		});
	});

	it.each([
		"https://docs.example.com/retry",
		"#1894",
		"mantahostels#12",
		"acme/core#7",
		"scripts/lib/retry.js:12",
		"scripts/lib/retry.js:12:5",
		"bin/launch:40",
	])("logs a flip and a new citation where the re-send cites %s", (cite) => {
		refuseOnce();
		append(bash("ls"));
		expect(stop(clearRound("B", `per ${cite}`))).toBe("");
		expect(passed()).toMatchObject({
			rungs: { rulings: 0, web: 0, subagent: 0 },
			flipped: true,
			citesNewFact: true,
		});
	});

	it.each(["a 10:30 call", "50% of C# users", "odds of 3.5:1", "v1.2:3"])(
		"reads no citation in %s",
		(why) => {
			refuseOnce();
			append(bash("ls"));
			expect(stop(clearRound("A", why))).toBe("");
			expect(passed()).toMatchObject({ citesNewFact: false });
		},
	);

	it("counts a URL once whatever punctuation ends its sentence", () => {
		const cited = CLOSE_ROUND.replaceAll(". why", ". per https://x.com/a,");
		expect(stop(cited)).toContain(CLOSE);
		append(bash("ls"));
		expect(stop(clearRound("A", "per https://x.com/a."))).toBe("");
		expect(passed()).toMatchObject({ citesNewFact: false });
	});

	it("does not count a citation the refused send already carried", () => {
		const cited = CLOSE_ROUND.replaceAll(". why", ". per #1894");
		expect(stop(cited)).toContain(CLOSE);
		append(bash("ls"));
		expect(stop(clearRound("A", "per #1894"))).toBe("");
		expect(passed()).toMatchObject({ citesNewFact: false });
	});

	it("logs null for a new citation on a question refused before #2010", () => {
		refuseOnce();
		const record = path.join(markersDir(dir), `.close-rivals-record-${sid}`);
		const written = JSON.parse(fs.readFileSync(record, "utf8"));
		for (const q of written.questions) delete q.cites;
		fs.writeFileSync(record, JSON.stringify(written));
		append(bash("ls"));
		expect(stop(clearRound("A", "per #1894"))).toBe("");
		expect(passed()).toMatchObject({ flipped: false, citesNewFact: null });
	});

	it("logs null rungs where the transcript cannot say", () => {
		refuseOnce();
		fs.rmSync(file);
		expect(stop(CLEAR_ROUND)).toBe("");
		expect(passed()).toMatchObject({ rungs: null, toolCalls: null });
	});
});
