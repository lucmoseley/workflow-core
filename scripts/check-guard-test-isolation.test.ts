// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	git,
	run,
	SCRIPT,
	track,
	trackGuard,
	trackGuardLog,
	trackNodeGuard,
} from "./lib/guard-test-isolation-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const quietGuard = (name: string) =>
	track(`scripts/${name}`, "echo '{}'\nexit 0\n");

describe("a test that spawns a fail-open-logging guard", () => {
	it("fails when it lets the guard inherit the real CLAUDE_CONFIG_DIR, naming the test file", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-x.sh");\n' +
				"spawnSync(GUARD, [], { env: { ...process.env } });\n",
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/guard-x.test.ts");
		expect(r.out).toContain("CLAUDE_CONFIG_DIR");
	});

	it("passes when it redirects CLAUDE_CONFIG_DIR", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-x.sh");\n' +
				"spawnSync(GUARD, [], { env: { CLAUDE_CONFIG_DIR: tmp } });\n",
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK:");
	});

	it("follows the source chain — a guard reaching guard-log.sh through a lib", () => {
		trackGuard("guard-x.sh", "guard-log.sh");
		track(
			"scripts/guard-x.test.ts",
			'spawnSync(path.join(__dirname, "guard-x.sh"), []);\n',
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/guard-x.test.ts");
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-x.sh",
		]);
	});

	it("names the guard it found spawned", () => {
		trackGuard("guard-x.sh");
		track("scripts/guard-x.test.ts", 'spawnSync("guard-x.sh", []);\n');
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-x.sh",
		]);
	});
});

describe("what it declines to flag", () => {
	it("passes a test that only names a guard in a string", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/registrations.test.ts",
			'const settings = read("settings.json");\n' +
				'expect(settings).toContain("scripts/guard-x.sh");\n' +
				"spawnSync(process.execPath, [CLI]);\n",
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.json).toBeDefined();
	});

	it("passes a test spawning a guard that records no fail-opens", () => {
		trackGuardLog();
		quietGuard("guard-quiet.sh");
		track(
			"scripts/guard-quiet.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-quiet.sh");\n' +
				"spawnSync(GUARD, []);\n",
		);
		expect(run().status).toBe(0);
	});

	it("counts only the tests that spawn one", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			'spawnSync(path.join(__dirname, "guard-x.sh"), [], { env: { CLAUDE_CONFIG_DIR: t } });\n',
		);
		track("scripts/other.test.ts", "spawnSync(process.execPath, [CLI]);\n");
		expect(run("--json").json().spawningTests).toBe(1);
	});
});

describe("indirection, assumed guilty", () => {
	it("reads no binding spelt inside a string as one the file holds (#3046)", () => {
		trackNodeGuard("guard-n.js");
		track("scripts/x.js", "");
		track(
			"scripts/x.test.ts",
			'const SCRIPT = path.resolve(__dirname, "x.js");\n' +
				"write('const GUARD = path.join(__dirname, \"guard-n.js\");\\n');\n" +
				"spawnSync(process.execPath, [SCRIPT]);\n",
		);
		expect(run().status).toBe(0);
	});

	it("flags a spawn of an argv[0] it cannot resolve, naming the test file and recording the guard", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-x.sh");\n' +
				"const at = copyGuardTo(tmp);\n" +
				"spawnSync(at, [], { env: { ...process.env } });\n",
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/guard-x.test.ts");
		expect(run("--json").json().findings[0].guards).toEqual([
			"scripts/guard-x.sh",
		]);
	});

	it("does not read an interpreter spawn as indirection", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/reads-guard.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-x.sh");\n' +
				"expect(fs.readFileSync(GUARD, 'utf8')).toContain('source');\n" +
				'spawnSync("bash", ["-c", "true"]);\n',
		);
		expect(run().status).toBe(0);
	});

	it("does not read a fixed program's literal as indirection (#2143)", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/reads-guard.test.ts",
			'const GUARD = path.resolve(__dirname, "guard-x.sh");\n' +
				'spawnSync("which", ["jq"]);\n',
		);
		expect(run().status).toBe(0);
	});
});

describe("a shared helper that spawns the guard its caller hands it (#837)", () => {
	const helper = (rel: string, env: string) =>
		track(
			rel,
			"export const runGuard = (guard: string) =>\n" +
				`\tspawnSync(guard, [], { env: { ...process.env, ${env} } });\n`,
		);
	const caller = (importSpec: string) =>
		track(
			"scripts/guard-x.test.ts",
			`import { runGuard } from "${importSpec}";\n` +
				'const GUARD = path.resolve(__dirname, "guard-x.sh");\n' +
				"runGuard(GUARD);\n",
		);

	it("blames the helper, naming the guard its importer hands it", () => {
		trackGuard("guard-x.sh");
		helper("scripts/guard-x-fixture.ts", "A: 1");
		caller("./guard-x-fixture");
		const r = run("--json");
		expect(r.status).toBe(1);
		const out = run().out;
		expect(out).toContain("scripts/guard-x-fixture.ts, a shared test helper");
		expect(out).toContain(
			"a helper must set CLAUDE_CONFIG_DIR in its own spawn env",
		);
		expect(r.json().findings).toEqual([
			expect.objectContaining({
				file: "scripts/guard-x-fixture.ts",
				guards: ["scripts/guard-x.sh"],
			}),
		]);
	});

	it("follows an import into scripts/lib", () => {
		trackGuard("guard-x.sh");
		helper("scripts/lib/x-testkit.ts", "A: 1");
		caller("./lib/x-testkit.ts");
		expect(run("--json").json().findings[0].file).toBe(
			"scripts/lib/x-testkit.ts",
		);
	});

	it("passes a helper that sets CLAUDE_CONFIG_DIR in its spawn env", () => {
		trackGuard("guard-x.sh");
		helper("scripts/guard-x-fixture.ts", "CLAUDE_CONFIG_DIR: tmp");
		caller("./guard-x-fixture");
		const r = run("--json");
		expect(r.status).toBe(0);
		expect(r.json().spawningTests).toBe(1);
	});

	it("does not read a comment or a caller-override read as the redirect", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x-fixture.ts",
			"// fail-opens log under CLAUDE_CONFIG_DIR\n" +
				"const cfg = ctx().env?.CLAUDE_CONFIG_DIR;\n" +
				"export const runGuard = (guard: string) =>\n" +
				"\tspawnSync(guard, [], { env: { ...process.env, ...ctx().env } });\n",
		);
		caller("./guard-x-fixture");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/guard-x-fixture.ts, a shared test helper");
	});

	it("does not read a type annotation as the redirect", () => {
		trackGuard("guard-x.sh");
		helper("scripts/guard-x-fixture.ts", "A: 1");
		fs.appendFileSync(
			path.join(dir, "scripts/guard-x-fixture.ts"),
			"type Env = { CLAUDE_CONFIG_DIR: string };\n",
		);
		git("add", "--", "scripts/guard-x-fixture.ts");
		caller("./guard-x-fixture");
		expect(run().out).toContain(
			"scripts/guard-x-fixture.ts, a shared test helper",
		);
	});

	it("passes a helper no logging-guard test imports", () => {
		trackGuard("guard-x.sh");
		helper("scripts/guard-x-fixture.ts", "A: 1");
		track(
			"scripts/other.test.ts",
			'import { runGuard } from "./guard-x-fixture";\nrunGuard("/bin/true");\n',
		);
		expect(run().status).toBe(0);
	});
});

describe("the escape hatch and the caller-side cap", () => {
	it("drops a file whose comment names an issue", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			"/* isolation-exempt: #4242 */\n" +
				'spawnSync(path.join(__dirname, "guard-x.sh"), []);\n',
		);
		expect(run().status).toBe(0);
	});

	it("counts an exempt file out of the all-clear it reports", () => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			"// isolation-exempt: #4242\n" +
				'spawnSync(path.join(__dirname, "guard-x.sh"), []);\n',
		);
		const r = run("--json");
		expect(r.json().exempt).toBe(1);
		expect(r.json().summary).toContain("1 exempt");
	});

	it.each([
		["no pointer", "/* isolation-exempt: */"],
		["prose", "/* isolation-exempt: refuses before it can log. */"],
	])("ignores a marker carrying %s", (_what, marker) => {
		trackGuard("guard-x.sh");
		track(
			"scripts/guard-x.test.ts",
			`${marker}\nspawnSync(path.join(__dirname, "guard-x.sh"), []);\n`,
		);
		expect(run().status).toBe(1);
	});

	it("--warn reports the finding without gating", () => {
		trackGuard("guard-x.sh");
		track("scripts/guard-x.test.ts", 'spawnSync("guard-x.sh", []);\n');
		const r = run("--warn");
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN:");
	});
});

describe("apparatus failures are BROKEN, never green", () => {
	it("is BROKEN outside a git repo", () => {
		const loose = fs.mkdtempSync(path.join(os.tmpdir(), "not-a-repo-"));
		const r = runInProcess(SCRIPT, [], { cwd: loose });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"git rev-parse failed while locating the repo root",
		);
		fs.rmSync(loose, { recursive: true, force: true });
	});
});
