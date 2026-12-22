// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	run,
	track,
	trackGuard,
	trackNodeGuard,
} from "./lib/guard-test-isolation-testkit.ts";

describe("a test that runs a Node guard entry (#2898)", () => {
	const nodeTest = (body: string) =>
		track(
			"scripts/guard-n.test.ts",
			`const GUARD = path.resolve(__dirname, "guard-n.js");\n${body}`,
		);

	it("fails a node spawn that lets the entry inherit the real CLAUDE_CONFIG_DIR, naming the test file", () => {
		trackNodeGuard("guard-n.js");
		nodeTest("spawnSync(process.execPath, [GUARD], { env: process.env });\n");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"scripts/guard-n.test.ts spawns scripts/guard-n.js",
		);
		expect(r.out).toContain("CLAUDE_CONFIG_DIR");
	});

	it("fails an in-process run of a logging entry with no redirect, naming the entry", () => {
		trackNodeGuard("guard-n.js");
		nodeTest("runInProcess(GUARD, [], { stdin });\n");
		expect(run("--json").json().findings[0]).toMatchObject({
			file: "scripts/guard-n.test.ts",
			guards: ["scripts/guard-n.js"],
		});
	});

	it("fails a node spawn of an .mts entry with no redirect, naming it (#6266)", () => {
		trackNodeGuard("guard-n.js");
		track(
			"scripts/guard-m.mts",
			'import { run } from "./lib/guard-entry.js";\nrun({});\n',
		);
		track(
			"scripts/guard-m.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-m.mts");\nspawnSync(process.execPath, [GUARD], { env: process.env });\n',
		);
		expect(run("--json").json().findings[0]).toMatchObject({
			file: "scripts/guard-m.test.ts",
			guards: ["scripts/guard-m.mts"],
		});
	});

	it("passes one that redirects CLAUDE_CONFIG_DIR", () => {
		trackNodeGuard("guard-n.js");
		nodeTest("runInProcess(GUARD, [], { env: { CLAUDE_CONFIG_DIR: tmp } });\n");
		const r = run("--json");
		expect(r.status).toBe(0);
		expect(r.json().spawningTests).toBe(1);
	});

	it("follows the require chain — an entry reaching guard-entry.js through a lib", () => {
		trackNodeGuard("guard-n.js", "guard-dispatch.js");
		nodeTest('execFileSync("node", [GUARD]);\n');
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-n.js",
		]);
	});

	it("judges an entry taking the logger straight from entry-input.js, as record-divergence.js does (#2899)", () => {
		track("scripts/lib/entry-input.js", "module.exports = { logger() {} };\n");
		track("scripts/guard-n.js", 'require("./lib/entry-input.js");\n');
		nodeTest("runInProcess(GUARD, [], { stdin });\n");
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-n.js",
		]);
	});

	it("judges an entry calling arbiter-core.js's logError without entry-input.js, as the Stop guards do (#3046)", () => {
		track(
			"scripts/lib/arbiter-core.js",
			"module.exports = { logError() {} };\n",
		);
		track(
			"scripts/guard-n.js",
			'const { logError } = require("./lib/arbiter-core");\nlogError("guard-n", e);\n',
		);
		nodeTest("runInProcess(GUARD, [], { stdin });\n");
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-n.js",
		]);
	});

	it("judges an entry reaching fail-open-logger.js through a lib", () => {
		track(
			"scripts/lib/fail-open-logger.js",
			'require("./arbiter-store");\nmodule.exports = { failOpenLogger() {} };\n',
		);
		track("scripts/lib/refusal-limb.js", 'require("./fail-open-logger");\n');
		track("scripts/guard-n.js", 'require("./lib/refusal-limb");\n');
		nodeTest("runInProcess(GUARD, [], { stdin });\n");
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-n.js",
		]);
	});

	it("does not count an entry requiring the arbiter libs for anything but logError", () => {
		track(
			"scripts/lib/arbiter-core.js",
			"function logError() {}\nmodule.exports = { logError, readRecord() {} };\n",
		);
		track(
			"scripts/lib/arbiter-store.js",
			'const core = require("./arbiter-core");\nmodule.exports = { logError: core.logError };\n',
		);
		track(
			"scripts/guard-n.js",
			'const { readRecord } = require("./lib/arbiter-core");\n' +
				'const store = require("./lib/arbiter-store");\n' +
				"// logError(e) would be the fail-open\n" +
				'const name = "logError(";\n',
		);
		nodeTest("runInProcess(GUARD, [], { stdin });\n");
		expect(run("--json").json().spawningTests).toBe(0);
	});

	it("reads a node spawn's script past its flags, and a lib test's `../` entry", () => {
		trackNodeGuard("guard-n.js");
		track(
			"scripts/lib/n.test.ts",
			'const GUARD = path.resolve(__dirname, "../guard-n.js");\n' +
				'spawnSync("node", ["--no-warnings", GUARD]);\n',
		);
		expect(run("--json").json().findings[0]).toMatchObject({
			file: "scripts/lib/n.test.ts",
			guards: ["scripts/guard-n.js"],
		});
	});

	it("reads a node spawn whose args are no literal array as indirection", () => {
		trackNodeGuard("guard-n.js");
		nodeTest("spawnSync(process.execPath, argv);\n");
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-n.js",
		]);
	});

	it("does not bind a name used as a subscript key", () => {
		trackNodeGuard("guard-n.js");
		track(
			"scripts/fires.test.ts",
			'const needles = guards["guard-n.js"].needles;\n' +
				"runInProcess(CLI, []);\n",
		);
		expect(run().status).toBe(0);
	});

	it("does not read `node -e` source as a script run", () => {
		trackNodeGuard("guard-n.js");
		nodeTest('spawnSync(process.execPath, ["-e", code]);\n');
		expect(run().status).toBe(0);
	});

	it("passes a run of an entry that does not log", () => {
		track("scripts/guard-n.js", "process.exit(0);\n");
		nodeTest("runInProcess(GUARD, []);\n");
		expect(run().status).toBe(0);
	});

	it("never reads a lib it requires as an entry it runs", () => {
		trackNodeGuard("guard-n.js");
		track(
			"scripts/lib/entry.test.ts",
			'const kit = require("./guard-entry.js");\nrunInProcess(CLI, []);\n',
		);
		expect(run().status).toBe(0);
	});

	it("does not charge a node run with a bash guard it cannot be running", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-x.sh");\n' +
				"runInProcess(CHECKER, []);\n",
		);
		expect(run().status).toBe(0);
	});

	it("does not read a call spelt inside a string as a run", () => {
		trackNodeGuard("guard-n.js");
		nodeTest(
			"fs.writeFileSync(at, 'spawnSync(process.execPath, [GUARD]);');\n",
		);
		expect(run().status).toBe(0);
	});

	it("hands a helper's opaque node run only its importers' Node entries", () => {
		trackGuard("guard-x.sh");
		trackNodeGuard("guard-n.js");
		track(
			"scripts/run-fixture.ts",
			"export const runIt = (script: string) => runInProcess(script, []);\n",
		);
		track(
			"scripts/guard-n.test.ts",
			'import { runIt } from "./run-fixture";\n' +
				'runIt(path.resolve(__dirname, "guard-n.js"));\n' +
				'const SH = path.resolve(__dirname, "guard-x.sh");\n',
		);
		expect(run("--json").json().findings).toEqual([
			expect.objectContaining({
				file: "scripts/run-fixture.ts",
				guards: ["scripts/guard-n.js"],
			}),
		]);
	});

	it("passes a helper that stubs CLAUDE_CONFIG_DIR", () => {
		trackNodeGuard("guard-n.js");
		track(
			"scripts/run-fixture.ts",
			'vi.stubEnv("CLAUDE_CONFIG_DIR", tmp);\n' +
				"export const runIt = (script: string) => runInProcess(script, []);\n",
		);
		track(
			"scripts/guard-n.test.ts",
			'import { runIt } from "./run-fixture";\n' +
				'runIt(path.resolve(__dirname, "guard-n.js"));\n',
		);
		expect(run().status).toBe(0);
	});

	describe("a test calling a helper that sets process.env.CLAUDE_CONFIG_DIR, as freshSandbox does (#3046)", () => {
		const kit = (body: string) =>
			track(
				"scripts/lib/arbiter-testkit.ts",
				`export function freshSandbox() {\n\tbeforeEach(() => {\n\t\t${body}\n\t});\n}\nexport const other = () => {};\n`,
			);
		const setsConfigDir = 'vi.stubEnv("CLAUDE_CONFIG_DIR", home);';
		const test = (call: string, env = "{ ...process.env }") =>
			track(
				"scripts/guard-n.test.ts",
				'import { freshSandbox, other } from "./lib/arbiter-testkit";\n' +
					`${call}\n` +
					'const GUARD = path.resolve(__dirname, "guard-n.js");\n' +
					`runInProcess(GUARD, [], { env: ${env} });\n`,
			);

		it("passes where it calls the helper and spreads process.env", () => {
			trackNodeGuard("guard-n.js");
			kit(setsConfigDir);
			test("const sb = freshSandbox();");
			expect(run().status).toBe(0);
		});

		it("fails where the assignment is only a comment", () => {
			trackNodeGuard("guard-n.js");
			kit(`// ${setsConfigDir}`);
			test("const sb = freshSandbox();");
			expect(run().status).toBe(1);
		});

		it("fails where it imports the helper but calls only another export", () => {
			trackNodeGuard("guard-n.js");
			kit(setsConfigDir);
			test("other();");
			expect(run().status).toBe(1);
		});

		it("fails where no spawn spreads process.env", () => {
			trackNodeGuard("guard-n.js");
			kit(setsConfigDir);
			test("const sb = freshSandbox();", "{ PATH: p }");
			expect(run().status).toBe(1);
		});
	});

	describe("a test giving a spawn the env a helper builds with CLAUDE_CONFIG_DIR, as mutation-hold-testkit's env does (#4943)", () => {
		const kit = (body: string) =>
			track(
				"scripts/lib/hold-testkit.ts",
				`export const env = (extra = {}) => ({\n\t...process.env,\n\t${body}\n\t...extra,\n});\nexport const other = () => ({});\n`,
			);
		const test = (env: string) =>
			track(
				"scripts/guard-n.test.ts",
				'import { env, other } from "./lib/hold-testkit";\n' +
					'const GUARD = path.resolve(__dirname, "guard-n.js");\n' +
					`runInProcess(GUARD, [], { env: ${env} });\n`,
			);

		it("passes where the spawn's env is the builder's", () => {
			trackNodeGuard("guard-n.js");
			kit("CLAUDE_CONFIG_DIR: scratch,");
			test("env()");
			expect(run().status).toBe(0);
		});

		it("fails where the key is only a comment", () => {
			trackNodeGuard("guard-n.js");
			kit("// CLAUDE_CONFIG_DIR: scratch,");
			test("env()");
			expect(run().status).toBe(1);
		});

		it("fails where the key is only typed", () => {
			trackNodeGuard("guard-n.js");
			kit("CLAUDE_CONFIG_DIR: string;");
			test("env()");
			expect(run().status).toBe(1);
		});

		it("fails where the spawn's env is another export's", () => {
			trackNodeGuard("guard-n.js");
			kit("CLAUDE_CONFIG_DIR: scratch,");
			test("other()");
			expect(run().status).toBe(1);
		});
	});
});
