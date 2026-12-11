// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-test-env-writes.js");
const ENV = "process.env";

let dir: string;

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" });

const track = (rel: string, body: string) => {
	fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), body);
	git("add", "--", rel);
};

const run = (...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: { ...process.env, GITHUB_ACTIONS: "" },
	});
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		json: () => JSON.parse(r.stdout),
	};
};

const emptyRepo = defineTemplate(emptyRepoTemplate);

beforeEach(() => {
	dir = emptyRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "test-env-writes-")),
	);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a direct process.env assignment in a test file", () => {
	it.each([
		["a dotted name", `${ENV}.FOO = "x";`, "FOO"],
		["a quoted key", `${ENV}["FOO"] = "x";`, "FOO"],
		["a computed key", `${ENV}[name] = "x";`, "[name]"],
		["??=", `${ENV}.FOO ??= "x";`, "FOO"],
		["||=", `${ENV}.FOO ||= "x";`, "FOO"],
		["+=", `${ENV}.FOO += "x";`, "FOO"],
		["&&=", `${ENV}.FOO &&= "x";`, "FOO"],
		["a whole-object replace", `${ENV} = { ...saved };`, "(whole object)"],
		[
			"an Object.assign into it",
			`Object.assign(${ENV}, { FOO: "x" });`,
			"(whole object)",
		],
		["a delete", `delete ${ENV}.FOO;`, "FOO"],
		["a computed delete", `delete ${ENV}[name];`, "[name]"],
	])(
		"fails on %s, naming the file, line, variable and fix",
		(kind, line, name) => {
			track("scripts/x.test.ts", `const a = 1;\n${line}\n`);
			const r = run();
			expect(r.status).toBe(1);
			const verb = kind.includes("delete") ? "deletes" : "assigns";
			expect(r.out).toContain(
				`scripts/x.test.ts:2 ${verb} process.env ${name}`,
			);
			expect(r.out).toContain("vi.stubEnv");
		},
	);

	it("reads every file vitest collects, not scripts/ alone", () => {
		track(".claude/skills/s/scripts/y.test.ts", `${ENV}.FOO = "x";\n`);
		track("root.test.js", `${ENV}.BAR = "x";\n`);
		const r = run("--json");
		expect(r.status).toBe(1);
		expect(r.json().findings.map((f: { file: string }) => f.file)).toEqual([
			".claude/skills/s/scripts/y.test.ts",
			"root.test.js",
		]);
	});

	it("fails on a scripts/ .ts helper a test imports", () => {
		track("scripts/lib/x-testkit.ts", `${ENV}.FOO = "x";\n`);
		expect(run().status).toBe(1);
	});
});

describe("what is no direct write", () => {
	it.each([
		["vi.stubEnv", 'vi.stubEnv("FOO", "x");'],
		["a read", `const v = ${ENV}.FOO;`],
		["a comparison", `if (${ENV}.FOO === "x") {}`],
		["a child env copy", `env.FOO = "x";`],
	])("passes %s", (_, line) => {
		track("scripts/x.test.ts", `${line}\n`);
		expect(run().status).toBe(0);
	});

	it.each([
		["a quoted string", `const fx = "${ENV}.FOO = x; delete ${ENV}.FOO;";`],
		["a template's text", `const fx = \`${ENV}.FOO = \${v};\`;`],
		["a comment", `// ${ENV}.FOO = "x";`],
	])("passes a write inside %s, which never runs (#7585)", (_, line) => {
		track("scripts/x.test.ts", `${line}\n`);
		expect(run().status).toBe(0);
	});

	it.each([
		[
			"beside a fixture string",
			`const fx = "${ENV}.FOO = x"; ${ENV}.BAR = "y";`,
			1,
		],
		[
			"in a template's placeholder",
			`const s = \`a\${(${ENV}.BAR = "y")}\`;`,
			1,
		],
		[
			"after a multi-line template",
			`const s = \`\n${ENV}.FOO = x\n\`;\n${ENV}.BAR = "y";`,
			4,
		],
		[
			"between two divisions",
			`const n = a++ / 2; ${ENV}.BAR = "y"; const m = 3 / 4;`,
			1,
		],
	])("still fails on a live write %s (#7585)", (_, source, line) => {
		track("scripts/x.test.ts", `${source}\n`);
		const r = run("--json");
		expect(r.status).toBe(1);
		expect(r.json().findings).toMatchObject([{ name: "BAR", line }]);
		expect(r.out).toContain(
			`scripts/x.test.ts:${line} assigns process.env BAR`,
		);
	});

	it("reports each write on a line, and one split across lines at its start", () => {
		track(
			"scripts/x.test.ts",
			`delete ${ENV}.FOO; ${ENV}.BAR = "y";\n${ENV}.BAZ\n\t= "z";\n`,
		);
		const names = run("--json")
			.json()
			.findings.map(
				(f: { name: string; line: number }) => `${f.name}:${f.line}`,
			);
		expect(names).toEqual(["FOO:1", "BAR:1", "BAZ:2"]);
	});

	it("leaves a shipped script and a .ts file outside scripts/ alone", () => {
		track("scripts/x.js", `${ENV}.FOO = "x";\n`);
		track("hooks/register.ts", `${ENV}.FOO = "x";\n`);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK: 0 test files and helpers read");
	});
});

describe("output shape", () => {
	it("--warn caps a FAIL to WARN and exit 0", () => {
		track("scripts/x.test.ts", `${ENV}.FOO = "x";\n`);
		const r = run("--warn");
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
	});

	it("reports JSON with each finding's file, variable and line", () => {
		track("scripts/x.test.ts", `${ENV}.FOO = "x";\n`);
		const f = run("--json").json().findings[0];
		expect(f).toMatchObject({
			file: "scripts/x.test.ts",
			name: "FOO",
			line: 1,
		});
	});
});
