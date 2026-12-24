// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { readRunCapMb, recordNamedRun } from "./run-cap.mts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-24T00:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();

const buildRow = (line: string, peakMb: number, over: object = {}) => {
	const words = line.split(" ");
	return {
		at: daysAgo(1),
		session: "s1",
		code: 0,
		command: words.filter((w) => !/^\w+\.py$/.test(w)).join(" "),
		files: words.filter((w) => /^\w+\.py$/.test(w)),
		peakMb,
		...over,
	};
};
const peakOf = (rows: ReturnType<typeof buildRow>[], line: string) => {
	const { write, cap } = buildLogs();
	return cap(line.split(" "), { namedRunLog: write("named.jsonl", rows) });
};

const TWICE = [
	buildRow("sh t.sh test_a.py test_b.py", 300),
	buildRow("sh t.sh test_a.py test_b.py", 250),
];

it("charges the highest peak of the runs that covered every file asked for", () => {
	expect(peakOf(TWICE, "sh t.sh test_a.py test_b.py")).toBe(300);
	expect(peakOf(TWICE, "sh t.sh test_b.py")).toBe(300);
	expect(peakOf(TWICE, "sh t.sh test_a.py test_c.py")).toBeNull();
});

it("reads another command's runs of the same files as no measure of this one", () => {
	expect(peakOf(TWICE, "pytest test_a.py")).toBeNull();
	expect(peakOf(TWICE, "sh t.sh -n8 test_a.py")).toBeNull();
});

it("lets an unfiltered run size a filtered one, and never the reverse", () => {
	const filtered = [
		buildRow("pytest -k one test_a.py", 90),
		buildRow("pytest -k one test_a.py", 95),
		buildRow("pytest test_b.py::t", 80),
		buildRow("pytest test_b.py::t", 85),
	];
	const unfiltered = [
		buildRow("pytest test_a.py", 700),
		buildRow("pytest test_a.py", 710),
	];
	expect(peakOf(unfiltered, "pytest -k one test_a.py")).toBe(710);
	expect(peakOf(unfiltered, "pytest test_a.py::t")).toBe(710);
	expect(peakOf(filtered, "pytest -k one test_a.py")).toBe(95);
	expect(peakOf(filtered, "pytest test_b.py::t")).toBe(85);
	expect(peakOf(filtered, "pytest test_a.py")).toBeNull();
	expect(peakOf(filtered, "pytest test_b.py")).toBeNull();
});

it("needs 2 passing runs, and counts a failed run's peak beside them", () => {
	const failed = buildRow("sh t.sh test_a.py", 900, { code: 1 });
	expect(peakOf([failed, failed, failed], "sh t.sh test_a.py")).toBeNull();
	expect(peakOf([failed, ...TWICE.slice(1)], "sh t.sh test_a.py")).toBeNull();
	expect(peakOf([failed, ...TWICE], "sh t.sh test_a.py")).toBe(900);
});

it("reads the last 5 covering runs of the last 7 days", () => {
	const at = (mb: number, over = {}) => buildRow("sh t.sh test_a.py", mb, over);
	const five = [100, 110, 120, 130, 140].map((mb) => at(mb));
	expect(peakOf([at(2000), ...five], "sh t.sh test_a.py")).toBe(140);
	const old = { at: daysAgo(8) };
	expect(peakOf([at(100, old), at(100, old)], "sh t.sh test_a.py")).toBeNull();
});

const buildLogs = () => {
	const dir = mkScratchDir("run-cap-");
	const write = (name: string, rows: object[]) => {
		const file = path.join(dir, name);
		fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
		return file;
	};
	const gate = (peaks: number[], at: string) =>
		write(
			"gate.jsonl",
			peaks.map((peakTreeMb) => ({
				at,
				repo: "r",
				command: "sh t.sh",
				outcome: "pass",
				runS: 60,
				peakTreeMb,
			})),
		);
	const lander = (peakMb: number, at: string) =>
		write(
			"lander.jsonl",
			Array.from({ length: 10 }, () => ({
				at,
				kind: "whole",
				tester: "local",
				verdict: "green",
				peakMb,
			})),
		);
	const said: string[] = [];
	const cap = (
		words: string[] | null,
		logs: Partial<Parameters<typeof readRunCapMb>[1]>,
	) =>
		readRunCapMb(
			words,
			{ gateLog: null, landerLog: null, namedRunLog: null, ...logs },
			{ repo: "r", now: NOW, log: (s) => said.push(s) },
		);
	return { dir, write, gate, lander, said, cap };
};

const FIVE = [900, 910, 970, 920, 930];

it("takes the whole-run peak from the lander's runs where the gate record has gone quiet", () => {
	const { gate, lander, cap } = buildLogs();
	const landerLog = lander(3350, daysAgo(1));
	expect(cap(null, { gateLog: gate(FIVE, daysAgo(9)), landerLog })).toBe(3350);
	expect(cap(null, { gateLog: gate(FIVE, daysAgo(2)), landerLog })).toBe(3350);
	expect(cap(null, { gateLog: gate([], daysAgo(1)), landerLog })).toBe(3350);
});

it("keeps the gate's peak where the lander has no recent measure, and caps nothing where neither has", () => {
	const { gate, lander, cap } = buildLogs();
	const landerLog = lander(3350, daysAgo(9));
	expect(cap(null, { gateLog: gate(FIVE, daysAgo(1)), landerLog })).toBe(970);
	expect(cap(null, { gateLog: gate(FIVE, daysAgo(9)), landerLog })).toBeNull();
});

it("charges a recorded run the lower of its files' peak and the whole run's", () => {
	const { dir, gate, cap } = buildLogs();
	const gateLog = gate(FIVE, daysAgo(0));
	const namedRunLog = path.join(dir, "named.jsonl");
	const words = ["sh", "t.sh", "tests/test_a.py"];
	const record = (peakMb: number) =>
		recordNamedRun(namedRunLog, words, {
			at: daysAgo(0),
			session: null,
			peakMb,
			code: 0,
		});
	record(206);
	expect(cap(words, { gateLog, namedRunLog })).toBe(970);
	record(180);
	expect(cap(words, { gateLog, namedRunLog })).toBe(206);
	record(4000);
	expect(cap(words, { gateLog, namedRunLog })).toBe(970);
});

it("says a record would not read, and caps on what does", () => {
	const { dir, gate, lander, said, cap } = buildLogs();
	const words = ["pytest", "test_a.py"];
	const gateLog = gate(FIVE, daysAgo(1));
	expect(cap(words, { gateLog, namedRunLog: dir })).toBe(970);
	expect(cap(words, { gateLog, landerLog: dir })).toBe(970);
	const landerLog = lander(3350, daysAgo(1));
	expect(cap(words, { gateLog: dir, landerLog })).toBe(3350);
	expect(said.map((s) => s.match(/^the (\S+) record/)?.[1])).toEqual([
		"named-run",
		"run",
		"gate-run",
	]);
});
