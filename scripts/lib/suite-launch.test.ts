// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { parseCommand, unwrap, walkCommands } from "./shell-parse.js";
import { literal, NO_RUN_ENV, QUOTED } from "./shell-words.js";
import {
	ASSUMED_WRAPPER_PORTS,
	asPytestRun,
	buildRunLaunchPorts,
	hasNamedTestFiles,
	isOtherRunner,
	isQueueable,
	isTimedSnapshot,
	isWholePytestRun,
	NO_HOST_PORTS,
	otherSuiteOf,
	suiteLaunchKind,
} from "./suite-launch.js";
import { PY_COLLECTED_TEST } from "./test-kind.mts";

const fakeReads = (
	files: Record<string, string | Error>,
	modules: string[] = [],
) => {
	const logs: string[] = [];
	const readAt = vi.fn((file: string) => {
		const got = files[file];
		if (got === undefined) return { state: "absent" as const };
		if (got instanceof Error)
			return {
				state: "unreadable" as const,
				error: got,
				message: got.message,
			};
		return { state: "read" as const, data: got };
	});
	return {
		logs,
		readAt,
		isDir: (dir: string) => modules.includes(dir),
		log: (what: string) => logs.push(what),
	};
};

const scripts: Record<string, string> = {
	test: "node --test",
	"test:changed": "node scripts/run-vitest.js --changed",
};
const ports = {
	runners: () => ["scripts/build-site.js"],
	isWrapperScript: buildRunLaunchPorts(
		{
			cwd: "/repo",
			fallbackCwd: "/repo",
			...fakeReads({ "/repo/package.json": JSON.stringify({ scripts }) }),
		},
		() => [],
	)({ dirs: () => ["/repo"] }).isWrapperScript,
};

const isTimed = (
	launch: Parameters<typeof isTimedSnapshot>[0]["launch"],
	words: string[],
	isLive: Parameters<typeof isTimedSnapshot>[0]["isLive"],
) =>
	isTimedSnapshot({
		launch,
		words,
		isLive,
		callsWrapper: () => true,
		leading: [],
		run: NO_RUN_ENV,
		spans: [],
	});

const kindOf = (command: string) => {
	const parsed = parseCommand(command, {});
	const out: string[] = [];
	walkCommands(
		parsed,
		(cmd) => {
			const typed = unwrap(cmd.words, parsed.spans)[0].words.map((w) => {
				if (!w.includes(QUOTED)) return w;
				const lit = literal(w, parsed.spans);
				return lit.known ? lit.text : w;
			});
			const l = suiteLaunchKind(typed, ports);
			out.push(
				l
					? `${l.kind}|${l.script}|[${l.ownAt.map((i) => typed[i]).join(" ")}]${l.elsewhere ? "|elsewhere" : ""}${l.queueRun ? "|queued" : ""}`
					: "none",
			);
		},
		{
			cwd: __dirname,
			fallbackCwd: __dirname,
			isDir: () => false,
			judged: null,
		},
	);
	return out.join("\n");
};

const LAUNCHES: [string, string][] = [
	["npm test", "npm-vitest|test|[]"],
	["npm run test", "npm-vitest|test|[]"],
	["npm run test:changed", "npm-vitest|test:changed|[]"],
	["npm run test:watch", "npm-watch|test:watch|[]"],
	["npm test:py", "npm-py|test:py|[]"],
	["npm run test:py", "npm-py|test:py|[]"],
	[`npm run "test"`, "npm-vitest|test|[]"],
	[`npm run 'test:changed' -- --queue`, "npm-vitest|test:changed|[--queue]"],
	[`npm "test"`, "npm-vitest|test|[]"],
	["npm t", "npm-vitest|test|[]"],
	["npm tst", "npm-vitest|test|[]"],
	["npm rum test", "npm-vitest|test|[]"],
	["npm urn test", "npm-vitest|test|[]"],
	["npm run-script test", "npm-vitest|test|[]"],
	["npm run-s test:changed", "npm-vitest|test:changed|[]"],
	["npm runScript test:py", "npm-py|test:py|[]"],
	["/usr/bin/npm run test", "npm-vitest|test|[]"],
	["node scripts/run-vitest.js", "wrapper||[]"],
	["node scripts/run-pytest.js --full", "npm-py||[--full]"],
	["node /abs/scripts/run-vitest.js a.test.ts", "wrapper||[a.test.ts]"],
	[`node "scripts/run-vitest.js"`, "wrapper||[]"],
	["node --test", "other||[]"],
	["node --test scripts/x.test.js", "other||[]"],
	["pytest", "other||[]"],
	["pytest -q tests/", "other||[]"],
	["python3 -m pytest", "other||[]"],
	["python -m unittest", "other||[]"],
	["python3 scripts/foo.test.py", "other||[]"],
	["python3 tests/test_foo.py", "other||[]"],
	[`python3 "scripts/foo.test.py"`, "other||[]"],
	["node scripts/build-site.js", "other||[]"],
	["node /home/u/fb/scripts/build-site.js", "other||[]"],
	["node scripts/queue-run.js -- node --test", "other||[]|queued"],
	["node /p/scripts/queue-run.js -- pytest -q", "other||[]|queued"],
	["node scripts/queue-run.js pytest", "other||[]|queued"],
	[
		"timeout 900 node scripts/queue-run.js -- timeout 600 python3 a.test.py",
		"other||[]|queued",
	],
	["node scripts/queue-run.js -- npm run test", "other||[]|queued"],
	[
		"node scripts/queue-run.js -- node scripts/build-site.js",
		"other||[]|queued",
	],
];

const NONES = [
	"npm run build",
	"npm run lint",
	"npm test:changed",
	"npm test:watch",
	"npm start",
	"npm rum build",
	`npm run "$SCRIPT"`,
	"node --test-reporter x.js",
	`python3 -c "import pytest"`,
	`node -e "require('x')"`,
	"node scripts/other.js",
	"vitest run",
	"node scripts/queue-run.js -- npm run test:changed",
	"node scripts/queue-run.js -- node scripts/queue-run.js -- pytest",
	"node scripts/queue-run.js -- ls",
	"node scripts/queue-run.js --",
];

describe("suiteLaunchKind", () => {
	it.each(LAUNCHES)("reads %s as a launch: %s", (command, kind) => {
		expect(kindOf(command)).toBe(kind);
	});

	it.each(NONES)("reads %s as no launch", (command) => {
		expect(kindOf(command)).toBe("none");
	});

	it.each([
		["npm run --silent test", "npm-vitest|test|[]"],
		["npm --silent run test -- a.test.ts", "npm-vitest|test|[a.test.ts]"],
		["npm -s test", "npm-vitest|test|[]"],
		["npm run --loglevel warn test:py", "npm-py|test:py|[]"],
		["npm run test --silent", "npm-vitest|test|[]"],
		["npm --prefix ../other run test", "npm-vitest|test|[]|elsewhere"],
		["npm run test --workspaces", "npm-vitest|test|[]|elsewhere"],
		["npm --workspace=pkg test", "npm-vitest|test|[]|elsewhere"],
	])(
		"reads %s, npm options around the script, as a launch: %s (#6059)",
		(command, kind) => {
			expect(kindOf(command)).toBe(kind);
		},
	);

	it.each([
		["npm run test --queue", "npm-vitest|test|[]"],
		["npm run test --silent a.test.ts", "npm-vitest|test|[a.test.ts]"],
		["npm test x.test.ts -s -- --full", "npm-vitest|test|[x.test.ts --full]"],
		["npm run test -- --silent", "npm-vitest|test|[--silent]"],
	])(
		"hands %s's script only its operands and the words after `--`: %s (#6065)",
		(command, kind) => {
			expect(kindOf(command)).toBe(kind);
		},
	);

	it.each([
		["npm run test", true],
		["npm --prefix ../other run test", false],
		["npm --workspace=pkg test", false],
	])(
		"reads %s's snapshot as this tree's only where no npm option sends it elsewhere: %s (#6065)",
		(command, snapshot) => {
			const words = command.split(" ");
			const launch = suiteLaunchKind(words, ports);
			expect(launch && isTimed(launch, words, () => true)).toBe(snapshot);
		},
	);

	it.each([
		["node scripts/queue-run.js -- pytest tests/test_a.py", false, true],
		["node scripts/queue-run.js pytest tests/test_a.py", false, true],
		["node scripts/queue-run.js -- pytest tests/test_a.py", true, false],
	])(
		"reads %s as a snapshot run only where its command reads no live path: %s (#8402)",
		(command, live, snapshot) => {
			const words = command.split(" ");
			const launch = suiteLaunchKind(words, ports);
			const asked: string[] = [];
			expect(
				launch &&
					isTimed(launch, words, (queueRun) => {
						asked.push([queueRun.script, ...queueRun.command].join(" "));
						return live;
					}),
			).toBe(snapshot);
			expect(asked).toEqual(["scripts/queue-run.js pytest tests/test_a.py"]);
		},
	);

	it.each([
		["node --no-warnings scripts/run-vitest.js --full", "wrapper||[--full]"],
		["node --max-old-space-size=4096 scripts/run-vitest.js", "wrapper||[]"],
		[
			"node --import tsx scripts/run-vitest.js a.test.ts",
			"wrapper||[a.test.ts]",
		],
		["node -- scripts/run-vitest.js --full", "wrapper||[--full]"],
		["nodejs scripts/run-vitest.js --full", "wrapper||[--full]"],
		["/usr/bin/nodejs scripts/run-pytest.js", "npm-py||[]"],
		["cd scripts && node run-vitest.js --full", "none\nwrapper||[--full]"],
		["node --no-warnings run-pytest.js -q", "npm-py||[-q]"],
		["nodejs --no-warnings scripts/queue-run.js -- pytest", "other||[]|queued"],
		["node --import tsx script.js", "none"],
		["nodejs tool.js", "none"],
		["node --check scripts/run-vitest.js", "none"],
		["node -e 0 scripts/run-vitest.js", "none"],
		["node scripts/other.js scripts/run-vitest.js", "none"],
		["node scripts/not-run-vitest.js", "none"],
	])("finds the script node runs in %s: %s (#8534)", (command, kind) => {
		expect(kindOf(command)).toBe(kind);
	});

	it("reads `npm run` with only options as no launch (#6059)", () => {
		expect(kindOf("npm run --silent")).toBe("none");
	});

	it.each([
		["node --run test", "npm-vitest|test|[]"],
		["node --run=test:changed", "npm-vitest|test:changed|[]"],
		["nodejs --run test:py", "npm-py|test:py|[]"],
		["node --run test:watch", "npm-watch|test:watch|[]"],
		["node --env-file .env --run test", "npm-vitest|test|[]"],
		["node --run test a.test.ts", "npm-vitest|test|[]"],
		[
			"node --run test b.test.ts -- a.test.ts --full",
			"npm-vitest|test|[a.test.ts --full]",
		],
		["node --run test --test a.test.ts", "npm-vitest|test|[]"],
		["node --test --run test", "npm-vitest|test|[]"],
		["node --check --run test", "npm-vitest|test|[]"],
		["node scripts/queue-run.js -- node --run test", "other||[]|queued"],
		["node --run build", "none"],
		["node --test --run build", "none"],
		["node --run pytest", "none"],
		["node --run coverage -- -m pytest", "none"],
	])("reads %s as npm's run of that script: %s (#8474)", (command, kind) => {
		expect(kindOf(command)).toBe(kind);
	});

	it.each(["node --run", "node a.js --run test", "node -- --run test"])(
		"reads %s, where node runs no package script, as no launch (#8474)",
		(command) => {
			expect(kindOf(command)).toBe("none");
		},
	);

	it("reads each segment on its own", () => {
		expect(kindOf("npm run build && pytest")).toBe("none\nother||[]");
	});
});

describe("isWholePytestRun (#4775)", () => {
	const whole = (argv: string[]) => isWholePytestRun(argv);

	it("reads a bare run as touched, never whole", () => {
		expect(whole([])).toBe(false);
		expect(whole(["--"])).toBe(false);
	});

	it.each([
		[["--", "scripts"], "a directory"],
		[["--", "--full"], "the lone `--full`"],
		[["--", "-x"], "flags alone"],
		[["--", "--deselect", "scripts/test_a.py::test_x"], "a deselected test"],
		[["--", "--ignore", "scripts/test_a.py"], "an ignored file"],
		[["--", "--junit-xml", "out.xml"], "an unlisted flag's value"],
		[["--", "scripts/test_a.py", "scripts/lib"], "a file beside a directory"],
		[["--", "scripts/helper.py"], "a Python file pytest does not collect"],
	])("reads %j as whole — %s", (argv) => {
		expect(whole(argv)).toBe(true);
	});

	it.each([
		[["--", "scripts/test_a.py"], "one test file"],
		[
			["--", "-x", "scripts/a_test.py", "scripts/b.test.py"],
			"files and a flag",
		],
		[["scripts/test_a.py::test_one"], "a node id"],
		[["--", "-k", "name", "-n", "4", "scripts/test_a.py"], "flags' values"],
	])("reads %j as a part run — %s", (argv) => {
		expect(whole(argv)).toBe(false);
	});
});

const suiteOf = (command: string) => otherSuiteOf(command.split(" "), () => []);
const named = (command: string) =>
	hasNamedTestFiles(command.split(" "), () => []);

describe("hasNamedTestFiles on `python3 -m unittest` (#5450)", () => {
	it.each([
		"python3 -m unittest tests.test_picker tests.test_bot",
		"python3 -m unittest tests.test_picker.PickerTest.test_one",
		"python3 -m unittest -v tests/test_picker.py",
		"python3 -m unittest -k slow tests.test_picker",
		"python3 -m unittest --durations 5 tests.checks_test",
	])("reads `%s` as a part-suite", (command) => {
		expect(named(command)).toBe(true);
	});

	it.each([
		["python3 -m unittest", "a bare run discovers"],
		["python3 -m unittest discover tests", "`discover`"],
		["python3 -m unittest -k slow", "`-k` with no target discovers"],
		["python3 -m unittest tests", "a package with no test segment"],
		[
			"python3 -m unittest pkg.Foo.test_x",
			"a module part with no test segment",
		],
		["python3 -m unittest tests.test_a tests/helper.py", "a non-test file"],
	])("reads `%s` as whole — %s", (command) => {
		expect(named(command)).toBe(false);
	});
});

describe("a suite behind an interpreter flag that takes a value (#8440)", () => {
	it.each([
		["node --import=tsx --test a.test.ts", "node-test"],
		["node --import tsx --test a.test.ts", "node-test"],
		["nodejs --import tsx --test a.test.ts", "node-test"],
		["node -r ./s.js --test", "node-test"],
		["node -C dev --test", "node-test"],
		["node --env-file .env --test", "node-test"],
		["node --test-reporter spec --test", "node-test"],
		["python3 -m pytest tests/", "pytest"],
		["python3 -W ignore -m pytest tests/", "pytest"],
		["python3 -X dev -m pytest tests/", "pytest"],
		["python3 -mpytest tests/", "pytest"],
		["python3 -Im pytest tests/", "pytest"],
		["python3 -mpdb -m pytest tests/", "pytest"],
		["python3 -m cProfile -o out -m pytest tests/", "pytest"],
		["python3 -m coverage run -m pytest tests/", "pytest"],
		["python3 -W ignore -m unittest", "unittest"],
		["python3 -W ignore .venv/bin/pytest", "pytest"],
		["python3 -X dev tests/test_a.py", "other"],
	])("reads `%s` as %s", (command, suite) => {
		expect(suiteOf(command)).toBe(suite);
	});

	it.each([
		"node --import tsx script.js",
		"node --import tsx script.js --test",
		"node --import tsx -e 0 --test",
		"node -c a.js --test",
		"node --import --test",
		"python3 -W ignore tool.py",
		"python3 -W ignore tool.py -m pytest",
		"python3 -W ignore -m pip install pytest",
		"python3 -m pdb tool.py",
		"python3 -W ignore -c pass -m pytest",
		"python3 -m",
	])("reads `%s` as no suite", (command) => {
		expect(suiteOf(command)).toBeNull();
	});

	it.each([
		["node --import tsx --test a.test.ts", true],
		["node --test --import tsx a.test.ts", true],
		["node --test --test-reporter spec a.test.ts", true],
		["node --test --test-name-pattern a.test.ts", false],
		["node --import tsx --test", false],
		["node --import tsx a.test.ts", false],
		["node --import tsx --test a.test.ts lib", false],
		["python3 -W ignore -m pytest tests/test_a.py", true],
		["python3 -mpytest tests/test_a.py", true],
		["python3 -munittest tests.test_a", true],
		["python3 -mpdb -m pytest tests/test_a.py", true],
		["python3 -X dev tests/test_a.py", true],
		["python3 -W ignore .venv/bin/pytest tests/test_a.py", true],
		["python3 -W ignore -m pytest tests/", false],
		["python3 -mpytest", false],
	])("reads `%s` as a part-suite: %s", (command, part) => {
		expect(named(command)).toBe(part);
	});
});

describe("a suite behind node flags outside the test runner's (#8474)", () => {
	it.each([
		"node --env-file-if-exists .env --test a.test.ts",
		"node --watch-path src --test a.test.ts",
		"node --disable-warning X --test a.test.ts",
	])("reads `%s` as node's test runner", (command) => {
		expect(suiteOf(command)).toBe("node-test");
	});
});

describe("`coverage run` reads as the Python run it wraps (#8474, #8578)", () => {
	it.each([
		["coverage run -m pytest tests/", "pytest"],
		[".venv/bin/coverage run --source=src -m unittest", "unittest"],
		["python3 -X dev .venv/bin/coverage run -m pytest tests/", "pytest"],
		["coverage run --branch --module pytest tests/", "pytest"],
		["coverage run -pm pytest tests/", "pytest"],
		["coverage run test_a.py", "other"],
		["python3 -m coverage run test_a.py", "other"],
		["coverage run --source src -p tests/test_a.py", "other"],
		["coverage run --source=src tests/test_a.py", "other"],
		["coverage run test_a.py -m slow", "other"],
	])("reads `%s` as %s", (command, suite) => {
		expect(suiteOf(command)).toBe(suite);
	});

	it.each([
		"coverage",
		"coverage report -m",
		"coverage run tool.py",
		"coverage run tool.py -m pytest",
		"python3 -m coverage run tool.py -m pytest",
		"coverage run --omit test_a.py tool.py",
		"coverage run",
		"coverage run -m",
		"coverage report test_a.py",
		"python3 tool.py coverage run -m pytest",
	])("reads `%s` as no suite", (command) => {
		expect(suiteOf(command)).toBeNull();
	});

	it.each([
		["coverage run -m pytest tests/test_a.py", true],
		["python3 .venv/bin/coverage run -m pytest tests/test_a.py", true],
		["coverage run -m pytest tests/", false],
		["coverage run test_a.py", true],
		["python3 -m coverage run test_a.py", true],
	])("reads `%s` as a part-suite: %s", (command, part) => {
		expect(named(command)).toBe(part);
	});
});

describe("isQueueable", () => {
	it("takes `npm run test:py`, whose queue is queue-run.js (#4775)", () => {
		expect(isQueueable(["npm", "run", "test:py", "--", "scripts"], ports)).toBe(
			true,
		);
	});
});

describe("a declared suiteRunners shell script (#8405)", () => {
	const runners = () => ["scripts/test.sh"];
	const queueable = (words: string[]) =>
		isQueueable(words, { ...ports, runners });

	it.each([
		"scripts/test.sh",
		"./scripts/test.sh",
		"/r/scripts/test.sh",
		"sh scripts/test.sh",
		"/bin/sh ./scripts/test.sh tests",
		"dash scripts/test.sh",
		"bash -e scripts/test.sh",
		"bash -o pipefail scripts/test.sh",
		"bash -euo pipefail scripts/test.sh",
		"bash -- scripts/test.sh",
		"node scripts/test.sh",
	])("is queueable as `%s`", (command) => {
		expect(queueable(command.split(" "))).toBe(true);
	});

	it.each([
		[["sh", "scripts/other.sh"]],
		[["scripts/other.sh"]],
		[["sh", "scripts/other.sh", "scripts/test.sh"]],
		[["sh", "-c", "echo scripts/test.sh"]],
		[["sh", "-c", "true", "scripts/test.sh"]],
		[["sh", "-s", "scripts/test.sh"]],
		[["sh", "-n", "scripts/test.sh"]],
		[["bash", "-en", "scripts/test.sh"]],
		[["bash", "-o", "noexec", "scripts/test.sh"]],
		[["sh"]],
		[["cat", "scripts/test.sh"]],
		[["node", "-c", "scripts/test.sh"]],
		[["node", "--check", "scripts/test.sh"]],
	])("is not run by %j", (words) => {
		expect(queueable(words)).toBe(false);
	});

	it.each([
		["sh scripts/test.sh tests/test_a.py bot/a.test.js", true],
		["bash -o pipefail scripts/test.sh tests/test_a.py::test_one", true],
		["scripts/test.sh bot/a.test.js", true],
		["node scripts/test.sh bot/a.test.js", true],
		["sh scripts/test.sh", false],
		["sh scripts/test.sh tests", false],
		["sh scripts/test.sh -v bot/a.test.js", false],
		["sh scripts/test.sh bot/a.test.js tests", false],
	])("reads `%s` as a part-suite: %s", (command, part) => {
		expect(hasNamedTestFiles(command.split(" "), runners)).toBe(part);
	});
});

// #2759
describe("isOtherRunner's Python test globs", () => {
	it("call a basename a test exactly where test-kind.mts's PY_COLLECTED_TEST does", () => {
		const bases = [
			"test_a.py",
			"a_test.py",
			"a.test.py",
			".test.py",
			"test_.py",
			"conftest.py",
			"a.py",
			"testa.py",
			"a_tests.py",
			"a.spec.py",
			"test_a.pyc",
		];
		expect(
			Object.fromEntries(
				bases.map((b) => [b, isOtherRunner(["python3", b], () => [])]),
			),
		).toEqual(
			Object.fromEntries(bases.map((b) => [b, PY_COLLECTED_TEST.test(b)])),
		);
	});
});

describe("buildRunLaunchPorts' isWrapperScript (#4276, #6930)", () => {
	const reader = (
		files: Record<string, string | Error>,
		modules: string[] = [],
		callCwd = "/repo",
	) => {
		const reads = fakeReads(files, modules);
		const portsOf = buildRunLaunchPorts(
			{ cwd: callCwd, fallbackCwd: callCwd, ...reads },
			() => [],
		);
		return {
			...reads,
			is: (script: string, ...dirs: string[]) =>
				portsOf({ dirs: () => dirs }).isWrapperScript(script),
		};
	};
	const pkg = JSON.stringify({ scripts });

	it("reads the npm script's body, reading each folder's package.json once", () => {
		const r = reader({ "/repo/package.json": pkg });
		expect(r.readAt).not.toHaveBeenCalled();
		expect(r.is("test", "/repo")).toBe(false);
		expect(r.is("test:changed", "/repo")).toBe(true);
		expect(r.readAt).toHaveBeenCalledTimes(1);
	});

	it("reads the nearest package.json up from the folder, as npm finds it", () => {
		expect(reader({ "/repo/package.json": pkg }).is("test", "/repo/a/b")).toBe(
			false,
		);
	});

	it("stops at a folder holding node_modules and no package.json, as npm does", () => {
		const r = reader({ "/repo/package.json": pkg }, ["/repo/pkg/node_modules"]);
		expect(r.is("test", "/repo/pkg")).toBe(true);
		expect(r.logs).toEqual([]);
	});

	it("answers yes, unlogged, where no folder up holds a package.json", () => {
		const r = reader({});
		expect(r.is("test", "/repo")).toBe(true);
		expect(r.logs).toEqual([]);
	});

	it("answers yes, logged, where package.json will not read or parse", () => {
		const unreadable = reader({ "/repo/package.json": new Error("EACCES") });
		const unparsed = reader({ "/repo/package.json": "{" });
		expect(unreadable.is("test", "/repo")).toBe(true);
		expect(unparsed.is("test", "/repo")).toBe(true);
		expect(unreadable.logs).toEqual([
			expect.stringMatching(/^package\.json unreadable in \/repo — /),
		]);
		expect(unparsed.logs).toEqual([
			expect.stringMatching(/^package\.json is not JSON in \/repo — /),
		]);
	});

	it("counts a run as the wrapper's where any folder it may run in reads so", () => {
		const files = {
			"/plain/package.json": JSON.stringify({
				scripts: { "test:changed": "vitest" },
			}),
			"/wrapped/package.json": pkg,
		};
		expect(reader(files).is("test:changed", "/plain", "/wrapped")).toBe(true);
		expect(reader(files).is("test:changed", "/plain")).toBe(false);
	});

	it("reads a folder the walk lost track of as the call's own", () => {
		const files = {
			"/plain/package.json": JSON.stringify({ scripts: { test: "vitest" } }),
		};
		expect(reader(files, [], "/plain").is("test", "")).toBe(false);
		expect(reader(files, [], "/elsewhere").is("test", "")).toBe(true);
	});
});

describe("asPytestRun on a script running the pytest wrapper (#8726)", () => {
	const body = "node scripts/run-pytest.js";
	const read = (command: string, given: Record<string, string>) =>
		asPytestRun(command.split(" "), {
			...NO_HOST_PORTS,
			packageScripts: () => given,
		}).join(" ");

	it.each([
		["npm test -- -q -n4 tests/test_a.py", "pytest -q -n4 tests/test_a.py"],
		["npm test -- --tb=short -k name", "pytest -n 2 --tb=short -k name"],
		["npm test -- --full", "pytest -n 2"],
	])("reads %s as %s", (command, run) => {
		expect(read(command, { test: body })).toBe(run);
	});

	it.each([
		["a pre script", { test: body, pretest: "true" }, "npm test"],
		["a post script", { test: body, posttest: "true" }, "npm test"],
		["a pytest variable", { test: `PYTEST_ADDOPTS=-n4 ${body}` }, "npm test"],
		["another workspace", { test: body }, "npm test -w other"],
		["another program", { test: "node scripts/run-vitest.js" }, "npm test"],
	])("leaves the words as given for %s", (_, given, command) => {
		expect(read(command, given)).toBe(command);
	});
});

describe("suiteLaunchKind on a script running the pytest wrapper (#8737)", () => {
	const body = "node scripts/run-pytest.js";
	const launch = (command: string, given: Record<string, string>) =>
		suiteLaunchKind(command.split(" "), {
			...NO_HOST_PORTS,
			packageScripts: () => given,
		});

	it("reads a script of its own name as npm-py, on the body's words and those typed", () => {
		expect(
			launch("npm run py -- tests/test_a.py", { py: `${body} -x` }),
		).toMatchObject({ kind: "npm-py", args: ["-x", "tests/test_a.py"] });
	});

	it.each(["test", "test:changed", "test:watch", "test:py"])(
		"reads `%s` by its body, not its name (#8745)",
		(name) => {
			expect(launch(`npm run ${name}`, { [name]: body })).toMatchObject({
				kind: "npm-py",
				script: name,
				args: [],
			});
		},
	);

	it.each([
		["runs vitest", { test: "node scripts/run-vitest.js" }],
		["is compound", { test: `${body} && true` }],
		["has a pre script", { test: body, pretest: "true" }],
	])(
		"leaves `test` the kind its name has where the body %s (#8745)",
		(_, given) => {
			expect(launch("npm test", given)).toEqual(
				suiteLaunchKind(["npm", "test"], NO_HOST_PORTS),
			);
		},
	);

	it("reads a bare `npm test` as vitest for a guard passing no package scripts (#8745)", () => {
		expect(suiteLaunchKind(["npm", "test"], ASSUMED_WRAPPER_PORTS)?.kind).toBe(
			"npm-vitest",
		);
	});

	it("reads no launch in a script that starts no pytest wrapper", () => {
		expect(launch("npm run py", { py: "node build.js" })).toBeNull();
	});
});
