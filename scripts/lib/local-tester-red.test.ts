// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { localTester } from "./local-tester.js";
import {
	BATCH0,
	commit,
	config,
	localTesterSandbox,
	recordingExec,
	tmp,
	work,
	write,
} from "./local-tester-testkit.ts";
import { buildRouteTable } from "./route-table-testkit.ts";
import { admitted } from "./suite-slot-fake.ts";

localTesterSandbox();

it("names the failing files vitest and pytest print", async () => {
	const lines = [
		" \u001b[31mFAIL\u001b[39m  scripts/a.test.ts > suite > it",
		" FAIL  scripts/a.test.ts > suite > other",
		" FAIL  scripts/b.test.ts [ scripts/b.test.ts ]",
		" ✓ scripts/c.test.ts (3 tests)",
		"FAILED scripts/test_d.py::test_x - AssertionError",
		"ERROR scripts/test_e.py - ImportError",
	];
	write(
		"fail.js",
		`console.log(${JSON.stringify(lines.join("\n"))}); process.exit(1);`,
	);
	for (const f of [
		"scripts/a.test.ts",
		"scripts/b.test.ts",
		"scripts/test_d.py",
		"scripts/test_e.py",
	])
		write(f, "");
	config({ commands: { test: "node fail.js" } });
	const printing = commit("printing");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, printing)).toEqual({
		kind: "red",
		files: [
			"scripts/a.test.ts",
			"scripts/b.test.ts",
			"scripts/test_d.py",
			"scripts/test_e.py",
		],
		failures: [
			{ file: "scripts/a.test.ts", test: "suite > it" },
			{ file: "scripts/a.test.ts", test: "suite > other" },
			{ file: "scripts/b.test.ts", test: "[ scripts/b.test.ts ]" },
			{
				file: "scripts/test_d.py",
				test: "test_x",
				message: "AssertionError",
				signature: expect.any(String),
			},
		],
	});
});

it("names only failing files the tree holds, a test's printed fixture output naming none (#2410)", async () => {
	const printed = (names: string[]) =>
		`console.log(${JSON.stringify(names.map((n) => ` FAIL  ${n} > it`).join("\n"))}); process.exit(1);`;
	write("scripts/real.test.ts", "");
	write(
		"fail.js",
		printed(["scripts/real.test.ts", "scripts/fixture.test.ts"]),
	);
	config({ commands: { test: "node fail.js" } });
	const mixed = commit("mixed");
	write("fail.js", printed(["scripts/fixture.test.ts"]));
	const phantom = commit("phantom");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, mixed)).toEqual({
		kind: "red",
		files: ["scripts/real.test.ts"],
		failures: [{ file: "scripts/real.test.ts", test: "it" }],
	});
	expect(await tester.verdict(BATCH0, phantom)).toEqual({
		kind: "unknown",
		reason: "node fail.js exited 1 naming no failing file in the tree",
	});
});

it("gives no verdict on a red whose named failures fall short of pytest's count, and a red naming its files where they meet it (#7904)", async () => {
	write("tests/test_log.py", "");
	const printed = (count: number) =>
		`console.log(${JSON.stringify(["FAILED tests/test_log.py::test_bm", `${count} failed, 9 passed in 1.00s`].join("\n"))}); process.exit(1);`;
	config({ commands: { test: "node fail.js" } });
	write("fail.js", printed(2));
	const short = commit("short");
	write("fail.js", printed(1));
	const whole = commit("whole");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, short)).toEqual({
		kind: "unknown",
		reason: "node fail.js exited 1 reporting 2 failures but naming 1",
	});
	expect(await tester.verdict(BATCH0, whole)).toMatchObject({
		kind: "red",
		files: ["tests/test_log.py"],
	});
});

it("marks the verdict proof failed on a red naming no failing file, and leaves it on a red naming one (#5294)", async () => {
	const record = path.join(
		work,
		".claude",
		"tmp",
		"markers",
		"verdict-proof.json",
	);
	const seed = () => {
		fs.mkdirSync(path.dirname(record), { recursive: true });
		fs.writeFileSync(
			record,
			JSON.stringify({ k: { verdict: "pass", at: "" } }),
		);
	};
	const verdict = () => JSON.parse(fs.readFileSync(record, "utf8")).k.verdict;
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});
	write("b.check.js", "throw new Error('red')");
	const named = commit("named");
	seed();
	expect((await tester.verdict(BATCH0, named)).kind).toBe("red");
	expect(verdict()).toBe("pass");
	config({ commands: { test: "exit 1" } });
	const nameless = commit("nameless");
	seed();
	expect((await tester.verdict(BATCH0, nameless)).kind).toBe("unknown");
	expect(verdict()).toBe("fail");
});

describe("a pytest red with a failing subtest beside a flaky failure (#7904)", () => {
	const pytestRed = (summary: string) =>
		`console.log(${JSON.stringify(
			[
				"=========================== short test summary info ============================",
				"FAILED tests/test_what_to_log.py::test_logs - assert False",
				"SUBFAILED(file='guides/suspect-distributions.html') tests/test_tokens.py::TestTokens::test_dark_only - AssertionError: light",
				summary,
			].join("\n"),
		)}); process.exit(1);`;
	const tester = () =>
		localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
		});
	const atRed = (summary: string) => {
		write("tests/test_what_to_log.py", "");
		write("tests/test_tokens.py", "");
		write("py.js", pytestRed(summary));
		config({ commands: { test: "node py.js" } });
		return commit("pytest red");
	};

	it("names the subtest's file, so a re-test of the named files covers it", async () => {
		expect(
			await tester().verdict(BATCH0, atRed("2 failed, 9 passed in 1.00s")),
		).toMatchObject({
			kind: "red",
			files: ["tests/test_what_to_log.py", "tests/test_tokens.py"],
		});
	});
});

it.each([
	["refused before it ran", 75, "exited 75, refused before the suite ran"],
	["ended on a signal", 137, "ended on signal 9 (exit 137)"],
])(
	"leaves the verdict proof standing where the suite %s, where #5294's nameless red marks it failed (#5983)",
	async (_how, exit, why) => {
		const record = path.join(
			work,
			".claude",
			"tmp",
			"markers",
			"verdict-proof.json",
		);
		fs.mkdirSync(path.dirname(record), { recursive: true });
		fs.writeFileSync(
			record,
			JSON.stringify({ k: { verdict: "pass", at: "" } }),
		);
		const tester = localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
		});
		config({ commands: { test: `exit ${exit}` } });
		expect(await tester.verdict(BATCH0, commit(`no-verdict-${exit}`))).toEqual({
			kind: "unknown",
			reason: `exit ${exit} ${why}`,
		});
		expect(JSON.parse(fs.readFileSync(record, "utf8")).k.verdict).toBe("pass");
	},
);

it("reruns only the named files, sending a Python one to pytest only where Python is routed", async () => {
	const pytest = path.join(tmp, "fake-pytest.js");
	const ran = path.join(tmp, "pytest-args");
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	write("b.check.js", "throw new Error('no')");
	write("test_x.py", "");
	const unrouted = commit("unrouted");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		pytest,
	});

	expect(
		await tester.verdict(BATCH0, unrouted, ["a.check.js", "test_x.py"]),
	).toEqual({
		kind: "green",
	});
	expect(fs.existsSync(ran)).toBe(false);

	write("docs/code-standards.md", buildRouteTable({ "**/test_*.py": "test" }));
	const routed = commit("routed");
	expect(
		await tester.verdict(BATCH0, routed, ["a.check.js", "test_x.py"]),
	).toEqual({
		kind: "green",
	});
	expect(fs.readFileSync(ran, "utf8")).toBe("test_x.py\n");
});
