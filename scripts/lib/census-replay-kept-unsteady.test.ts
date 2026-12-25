// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { payloadsOf, replayTwice } from "./census-replay.mts";
import {
	buildCounted,
	buildPrintingFile,
	ceiling,
	REL,
	readStoredOutputs,
	settleAt,
	takeRuns,
} from "./census-replay-kept-testkit.ts";
import { commit, dir, shaOf } from "./census-replay-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

const outside = () => path.join(dir, ".git", "outside");

describe("a payload reading what its key leaves out (#8470)", () => {
	const buildOutside = () =>
		buildCounted("outside", `cat ${shellQuote(outside())}`);
	const ageConfirmations = () => {
		for (const file of readStoredOutputs()) {
			const { key, value } = JSON.parse(fs.readFileSync(file, "utf8"));
			for (const entry of Object.values<{ confirmedIn: string[] }>(value))
				entry.confirmedIn = ["an earlier run"];
			fs.writeFileSync(file, JSON.stringify({ key, value }));
		}
	};

	it("is not called moved for a change outside the two commits, and is not kept", () => {
		fs.writeFileSync(outside(), "morning");
		expect(settleAt("HEAD", "HEAD^", buildOutside())).toEqual({});
		commit("scripts/a.txt", "three\n");
		fs.writeFileSync(outside(), "evening");
		takeRuns();
		expect(settleAt("HEAD", "HEAD~2", buildOutside())).toEqual({});
		expect(takeRuns()).toEqual(["three", "three", "one"]);
		expect(settleAt("HEAD", "HEAD~2", buildOutside())).toEqual({});
		expect(takeRuns()).toEqual(["three", "one"]);
	});

	it("is not called moved for one odd output, and is not kept", () => {
		const flickering = buildCounted(
			"flickering",
			'[ $(wc -l < "$RAN") -eq 2 ] && printf odd || printf even',
		);
		expect(settleAt("HEAD", "HEAD^", flickering)).toEqual({});
		expect(takeRuns()).toEqual(["two", "one", "two", "one"]);
		expect(settleAt("HEAD", "HEAD^", flickering)).toEqual({});
		expect(takeRuns()).toHaveLength(4);
	});

	it("is run once more on each side to confirm a move, then never again", () => {
		const read = buildPrintingFile();
		settleAt("HEAD", "HEAD^", read);
		ageConfirmations();
		commit("scripts/a.txt", "three\n");
		takeRuns();
		const moved = { [REL]: ["read"] };
		expect(settleAt("HEAD", "HEAD~2", read)).toEqual(moved);
		expect(takeRuns()).toEqual(["three", "three", "one"]);
		expect(settleAt("HEAD", "HEAD~2", read)).toEqual(moved);
		expect(settleAt("HEAD^", "HEAD~2", read)).toEqual(moved);
		expect(takeRuns()).toEqual([]);
	});
});

describe("replayTwice (#8470)", () => {
	it("runs a payload twice, and names one that varies, while the store holds an output for it", () => {
		const varying = buildCounted("varying", 'cat "$RAN"');
		settleAt("HEAD", "HEAD^", varying);
		takeRuns();
		const found = replayTwice(
			dir,
			{ sha: shaOf("HEAD"), rev: "HEAD" },
			{ [REL]: payloadsOf(REL, [varying]) },
			{ ceiling },
		);
		expect(found[REL]).toMatchObject({ payload: "varying" });
		expect(takeRuns()).toEqual(["two", "two"]);
	});
});
