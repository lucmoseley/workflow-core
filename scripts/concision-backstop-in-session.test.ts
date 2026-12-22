// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	ME,
	marker,
	markersDir,
	PARAGRAPH,
	readRecordedBase,
	record,
	repo,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { seenFrom } from "./lib/core-path-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";

backstopFixture();

const fromRepo = <T>(read: () => T) => seenFrom(repo, read);
const readerDispatch = () =>
	fromRepo(() => readRuleText("concision-reader-dispatch"));
const timesIn = (text: string, part: string) => text.split(part).length - 1;

describe("the pass runs in this session — mantahostels#1143, mantahostels#1099", () => {
	const wroteProse = () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);
	};

	it("tells the session to run the pass itself, on the recorded base", () => {
		wroteProse();

		const reason = run("stop") ?? "";
		expect(reason).toContain(
			`Run the concision-pass skill with fixed point ${readRecordedBase()}`,
		);
		expect(reason).not.toContain("Do NOT run that pass in this session");
		expect(reason).not.toContain("dispatch it (#1097)");
	});

	it("tells the session what route= to write", () => {
		wroteProse();

		const reason = run("stop") ?? "";
		expect(reason).toContain("'route=in-session'");
		expect(reason).not.toContain("route=subagent");
		expect(reason).not.toContain("route=mixed");
	});

	it("keeps the code signal's comment pass in this session too", () => {
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);

		const reason = run("stop") ?? "";
		expect(reason).toContain(
			"here in this session and not in a subagent (mantahostels#1143)",
		);
		expect(timesIn(reason, readerDispatch()), "the reader clause (#7416)").toBe(
			1,
		);
	});

	it("accepts a marker carrying route=, and one still missing it", () => {
		wroteProse();
		marker(
			`.concision-pass-${ME}`,
			`base=${readRecordedBase()}\nfindings=4\nroute=in-session\n`,
		);
		expect(run("stop")).toBeNull();

		fs.rmSync(path.join(markersDir(), `.concision-nagged-${ME}`), {
			force: true,
		});
		marker(`.concision-pass-${ME}`, `base=${readRecordedBase()}\nfindings=4\n`);
		expect(run("stop")).toBeNull();
	});

	it("still rejects a branch name as base= however the route reads", () => {
		wroteProse();
		marker(`.concision-pass-${ME}`, "base=main\nfindings=0\nroute=subagent\n");

		expect(run("stop")).toContain("not a 40-hex sha");
	});
});
