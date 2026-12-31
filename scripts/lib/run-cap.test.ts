// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { readChainCapMb, readRunCapMb, recordNamedRun } from "./run-cap.mts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-24T00:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();

const buildRow = (line: string, peakMb: number, over: object = {}) => {
	const words = line.split(" ");
	return {
		at: daysAgo(1),
		session: "s1",
		code: 0,
		command: words.filter((w) => !/^\w+(\.py|\.test\.js)$/.test(w)).join(" "),
		files: words.filter((w) => /^\w+(\.py|\.test\.js)$/.test(w)),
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

it("charges a file set from one passed run of it (#8673)", () => {
	expect(peakOf([TWICE[0]], "sh t.sh test_a.py test_b.py")).toBe(300);
	expect(peakOf([TWICE[0]], "sh t.sh test_a.py")).toBe(300);
});

it("charges a file from its own runs, not a heavier run beside it (#8673)", () => {
	const light = buildRow("sh t.sh test_a.py", 60);
	const beside = [1, 2, 3, 4, 5].map(() =>
		buildRow("sh t.sh test_a.py test_b.py", 2000),
	);
	expect(peakOf([light, ...beside], "sh t.sh test_a.py")).toBe(60);
});

it("passes over a lone red run of a file for the runs that covered it (#8673)", () => {
	const beside = [1, 2].map(() =>
		buildRow("sh t.sh test_a.py test_b.py", 2000),
	);
	const red = buildRow("sh t.sh test_a.py", 60, { code: 1 });
	expect(peakOf([red, ...beside], "sh t.sh test_a.py")).toBe(2000);
});

it("charges a changed command from another command's runs of the same files (#8574)", () => {
	expect(peakOf(TWICE, "python3 -m pytest -q -n 2 test_a.py")).toBe(300);
	const native = [
		buildRow("python3 -m pytest -n 4 test_a.py", 500),
		buildRow("pytest -q -p prof test_a.py", 200),
		buildRow("pytest --durations=5 test_a.py", 210),
	];
	expect(peakOf(native, "pytest -v test_a.py")).toBe(500);
});

it("sizes no run from one on fewer workers, a script's own count being unread", () => {
	const serial = [
		buildRow("pytest test_a.py", 200),
		buildRow("pytest -n 2 test_a.py", 210),
		buildRow("pytest -n 2 test_a.py", 220),
	];
	expect(peakOf(serial, "pytest -n2 -v test_a.py")).toBe(220);
	expect(peakOf(serial, "pytest -n 8 test_a.py")).toBeNull();
	expect(peakOf(serial, "sh t.sh test_a.py")).toBeNull();
	expect(peakOf(TWICE, "pytest -n 64 test_a.py")).toBeNull();
	const bare = [1, 2].map(() => buildRow("python3 test_a.py", 90));
	expect(peakOf(bare, "pytest test_a.py")).toBe(90);
	expect(peakOf(bare, "pytest -n 2 test_a.py")).toBeNull();
	const oneAtATime = "node --test --test-concurrency=1 a.test.js b.test.js";
	const node = [1, 2].map(() => buildRow(oneAtATime, 80));
	expect(peakOf(node, oneAtATime)).toBe(80);
	expect(peakOf(node, "node --test --test-concurrency=2 a.test.js")).toBeNull();
});

it("sizes no other command on a python run that names classes (#8660)", () => {
	const classes = ["python3 OneClass test_a.py", "python3 -v A.b test_a.py"];
	const rows = classes.flatMap((line) => [buildRow(line, 90)]);
	const whole = [1, 2].map(() => buildRow("python3 test_a.py", 2000));
	expect(
		peakOf([...whole, ...rows, ...rows, ...rows], "python3 test_a.py"),
	).toBe(2000);
	expect(peakOf([...rows, ...rows], "python3 test_a.py")).toBeNull();
	expect(peakOf([...rows, ...rows], classes[0] ?? "")).toBe(90);
});

it("sums the files' own peaks where no run covered them together", () => {
	const apart = [
		buildRow("sh t.sh test_a.py", 300),
		buildRow("sh t.sh test_a.py test_c.py", 350),
		buildRow("sh t.sh test_b.py", 100),
		buildRow("sh t.sh test_b.py", 120),
	];
	expect(peakOf(apart, "sh t.sh test_a.py test_b.py")).toBe(420);
	expect(peakOf(apart, "sh t.sh test_a.py test_b.py test_d.py")).toBeNull();
	const together = [...apart, ...TWICE];
	expect(peakOf(together, "sh t.sh test_a.py test_b.py")).toBe(300);
});

it("reads a unittest run of modules on its own command alone", () => {
	const modules = "python3 -m unittest test_one";
	expect(peakOf(TWICE, modules)).toBeNull();
	expect(peakOf(TWICE, `${modules} test_a.py`)).toBeNull();
	const ran = [buildRow(modules, 40), buildRow(modules, 45)];
	expect(peakOf(ran, modules)).toBe(45);
	expect(peakOf(ran, `${modules} -k follow_up`)).toBe(45);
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

it.each([
	"python3 -m pytest -m slow",
	"pytest -vk one",
	"pytest --collect-only",
	"node --test --test-name-pattern=one",
])("sizes no other command from a run narrowed by %s", (narrowed) => {
	const rows = [1, 2].map(() => buildRow(`${narrowed} test_a.py`, 50));
	expect(peakOf(rows, "pytest test_a.py")).toBeNull();
	expect(peakOf(rows, `${narrowed} test_a.py`)).toBe(50);
});

it("charges two runs that include red ones, never a lone red run (#8574)", () => {
	const red = buildRow("sh t.sh test_a.py", 900, { code: 1 });
	expect(peakOf([red], "sh t.sh test_a.py")).toBeNull();
	expect(peakOf([red, red], "sh t.sh test_a.py")).toBe(900);
	expect(peakOf([red, ...TWICE], "sh t.sh test_a.py")).toBe(900);
});

it("counts no run cut short before its tests ran", () => {
	const twice = (line: string, code: number) =>
		peakOf(
			[1, 2].map(() => buildRow(line, 60, { code })),
			line,
		);
	expect(twice("pytest test_a.py", 2)).toBeNull();
	expect(twice("pytest -qx test_a.py", 1)).toBeNull();
	expect(twice("pytest --maxfail=1 test_a.py", 1)).toBeNull();
	expect(twice("pytest -x test_a.py", 0)).toBe(60);
	const green = [1, 2].map(() => buildRow("pytest -x test_a.py", 60));
	expect(peakOf(green, "pytest test_a.py")).toBe(60);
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
			{ repo: "r", root: null, now: NOW, log: (s) => said.push(s) },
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
	expect(cap(words, { gateLog, namedRunLog })).toBe(970);
	record(206);
	expect(cap(words, { gateLog, namedRunLog })).toBe(206);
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

it("charges a run naming a class or method on its file's whole runs (#8695)", () => {
	const whole = [buildRow("python3 test_a.py", 500)];
	for (const run of [
		"python3 test_a.py Grammar",
		"python3 test_a.py Grammar.test_x Reads",
		"/usr/bin/python3 -m coverage run test_a.py Grammar",
		"python3 test_a.py -k x Grammar",
	])
		expect(peakOf(whole, run)).toBe(500);
	const narrowed = [buildRow("python3 Grammar test_a.py", 90)];
	expect(peakOf(narrowed, "python3 test_a.py")).toBeNull();
	expect(peakOf(narrowed, "python3 test_a.py Reads")).toBeNull();
});

it("charges an unmeasured file the repo's highest named run where no whole-run peak exists (#8695)", () => {
	const others = [100, 900, 200, 300, 400].map((mb) =>
		buildRow("python3 test_a.py", mb),
	);
	expect(peakOf(others, "python3 test_b.py")).toBe(900);
	expect(peakOf(others, "python3 test_b.py Grammar")).toBe(900);
	expect(peakOf(others.slice(1), "python3 test_b.py")).toBeNull();
	expect(peakOf(others, "python3 -m unittest test_one")).toBeNull();
	expect(peakOf(others, "pytest -n 8 test_b.py")).toBeNull();
	const { write, gate, cap } = buildLogs();
	const logs = {
		namedRunLog: write("named.jsonl", others),
		gateLog: gate(FIVE, daysAgo(1)),
	};
	expect(cap(["python3", "test_b.py"], logs)).toBe(970);
});

it("counts no narrowed run towards the repo's highest, and none past an unreadable record (#8695)", () => {
	const narrowed = [1, 2, 3, 4, 5].map(() =>
		buildRow("python3 Reads test_a.py", 90),
	);
	expect(peakOf(narrowed, "python3 test_a.py")).toBeNull();
	const whole = [1, 2, 3, 4, 5].map(() => buildRow("python3 test_a.py", 90));
	const { dir, write, cap } = buildLogs();
	const namedRunLog = write("named.jsonl", whole);
	const words = ["python3", "test_b.py"];
	expect(cap(words, { namedRunLog })).toBe(90);
	expect(cap(words, { namedRunLog, gateLog: dir })).toBeNull();
	expect(cap(words, { namedRunLog, landerLog: dir })).toBeNull();
});

it("charges a class-named run its own runs before its file's whole runs (#8695)", () => {
	const rows = [
		buildRow("python3 Grammar test_a.py", 90),
		buildRow("python3 test_a.py", 500),
	];
	expect(peakOf(rows, "python3 test_a.py Grammar")).toBe(90);
});

const buildFolderRow = (file: string, peakMb: number) =>
	buildRow("python3", peakMb, { files: [file] });

it("charges a scratch copy on the repo file it copies, never a same-named one (#8715)", () => {
	const { dir, write } = buildLogs();
	for (const file of ["test/test_a.py", "other/test_a.py"]) {
		fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), "");
	}
	const own = buildFolderRow(".claude/tmp/mut-2/test/test_a.py", 700);
	const namedRunLog = write("named.jsonl", [
		buildFolderRow("test/test_a.py", 500),
		own,
	]);
	const capOf = (line: string) =>
		readRunCapMb(
			line.split(" "),
			{ gateLog: null, landerLog: null, namedRunLog },
			{ repo: "r", root: dir, now: NOW, log: String },
		);
	for (const run of [
		"python3 .claude/tmp/mut-1/test/test_a.py -k 932",
		"python3 /tmp/copy/m1/test/test_a.py",
		"python3 /r/.claude/worktrees/w/.claude/tmp/base/test/test_a.py",
	])
		expect(capOf(run)).toBe(500);
	expect(capOf(`python3 ${own.files[0]}`)).toBe(700);
	expect(capOf("python3 .claude/tmp/mut-1/test_a.py")).toBeNull();
	expect(capOf("python3 .claude/tmp/mut-1/other/test_a.py")).toBeNull();
	expect(capOf("python3 elsewhere/test/test_a.py")).toBeNull();
	const twoCopies =
		"node --test .claude/tmp/m1/test/test_a.py .claude/tmp/m2/test/test_a.py";
	expect(capOf(twoCopies)).toBeNull();
});

it("charges a line of test commands the highest of its parts, each charged (#8715)", () => {
	const { write } = buildLogs();
	const namedRunLog = write("named.jsonl", [
		buildRow("python3 test_a.py", 200),
		buildRow("python3 test_b.py", 600),
	]);
	const chain = (...files: string[]) =>
		readChainCapMb(
			files.map((f) => ["python3", f]),
			{ gateLog: null, landerLog: null, namedRunLog },
			{ repo: "r", root: null, now: NOW, log: String },
		);
	expect(chain("test_a.py", "test_b.py")).toBe(600);
	expect(chain("test_a.py", "test_c.py")).toBeNull();
});
