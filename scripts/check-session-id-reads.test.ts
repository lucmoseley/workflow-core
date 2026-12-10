// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-session-id-reads.js");

let root: string;

const program = (rel: string, body: string) => {
	const at = path.join(root, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};

const run = () => {
	const r = runInProcess(SCRIPT, [], {
		cwd: root,
		env: { ...process.env, GITHUB_ACTIONS: "", CLAUDE_PROJECT_DIR: root },
	});
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};

const RAW = 'const me = process.env.CLAUDE_CODE_SESSION_ID ?? "";\n';
const ON_PRIMITIVE =
	'const { fromEnv } = require("./lib/session-id.js");\nconst me = fromEnv();\n';

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "session-id-reads-"));
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("check-session-id-reads", () => {
	it("FAILs a raw process.env read, naming file, line and fromEnv()", () => {
		program("scripts/raw.js", `"use strict";\n${RAW}`);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"FAIL: 1 CLAUDE_CODE_SESSION_ID read(s) outside fromEnv()",
		);
		expect(r.out).toContain(
			"1 site(s) read CLAUDE_CODE_SESSION_ID outside fromEnv(): scripts/raw.js:2.",
		);
		expect(r.out).toContain(
			"Fix: call fromEnv() from scripts/lib/session-id.js, as scripts/session-arbiter.js does,",
		);
	});

	it.each([
		[
			"a port env's member read",
			"const me = ctx.env.CLAUDE_CODE_SESSION_ID;\n",
		],
		["a bracket read", 'const me = process.env["CLAUDE_CODE_SESSION_ID"];\n'],
		[
			"a template-key bracket read",
			"const me = env[`CLAUDE_CODE_SESSION_ID`];\n",
		],
		["a destructuring read", "const { CLAUDE_CODE_SESSION_ID: me } = env;\n"],
		["a test of the read", "if (!io.env.CLAUDE_CODE_SESSION_ID) return;\n"],
	])("FAILs %s, naming its file and line", (_, body) => {
		program("scripts/lib/read.mjs", body);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("outside fromEnv(): scripts/lib/read.mjs:1.");
	});

	it("FAILs a raw read in a skill's script", () => {
		program(".claude/skills/x/scripts/mark.js", RAW);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain(".claude/skills/x/scripts/mark.js:1.");
	});

	it("passes fromEnv(), a delete, a write, a child-env key, a dropping destructure, a comment, a test and lib/session-id.js itself", () => {
		program("scripts/on.js", ON_PRIMITIVE);
		program("scripts/forget.js", "delete env.CLAUDE_CODE_SESSION_ID;\n");
		program("scripts/set.js", 'childEnv.CLAUDE_CODE_SESSION_ID = "s";\n');
		program(
			"scripts/child.js",
			'spawn("x", { env: { CLAUDE_CODE_SESSION_ID: "s" } });\n',
		);
		program(
			"scripts/drop.js",
			"const { CLAUDE_CODE_SESSION_ID: _, ...rest } = env;\n",
		);
		program("scripts/cites.js", "/* process.env.CLAUDE_CODE_SESSION_ID */\n");
		program("scripts/raw.test.js", RAW);
		program("scripts/lib/session-id.js", RAW);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"OK: 7 program(s), no CLAUDE_CODE_SESSION_ID read outside fromEnv().",
		);
	});
});
