// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { inProcess, spawned } from "./lib/check-in-process-testkit.ts";
import { copyRequireClosure } from "./lib/require-closure-testkit.ts";

const SCRIPT = path.resolve(__dirname, "check-session-id-reads.mts");

let root: string;

const program = (rel: string, body: string) => {
	const at = path.join(root, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};

const run = async () => {
	const r = await inProcess(SCRIPT, [], root);
	return { status: r.exit, out: `${r.stdout}${r.stderr}` };
};

const RAW = 'const me = process.env.CLAUDE_CODE_SESSION_ID ?? "";\n';
const ON_PRIMITIVE =
	'const { fromEnv } = require("./lib/session-id.js");\nconst me = fromEnv();\n';

beforeEach(() => {
	vi.stubEnv("GITHUB_ACTIONS", "");
	root = fs.mkdtempSync(path.join(os.tmpdir(), "session-id-reads-"));
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("check-session-id-reads", () => {
	it("FAILs a raw process.env read, naming file, line and fromEnv()", async () => {
		program("scripts/raw.js", `"use strict";\n${RAW}`);
		const r = await run();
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
		[
			"a destructuring read beside a nested pattern",
			"const { CLAUDE_CODE_SESSION_ID, x: { y } } = process.env;\n",
		],
		[
			"a destructured parameter (#7587)",
			"function owner({ CLAUDE_CODE_SESSION_ID }) { return CLAUDE_CODE_SESSION_ID; }\n",
		],
		[
			"a renaming destructured arrow parameter (#7587)",
			"const owner = ({ CLAUDE_CODE_SESSION_ID: id }) => id;\n",
		],
		[
			"a destructuring assignment (#7587)",
			"({ CLAUDE_CODE_SESSION_ID: me } = env);\n",
		],
		["a test of the read", "if (!io.env.CLAUDE_CODE_SESSION_ID) return;\n"],
	])("FAILs %s, naming its file and line", async (_, body) => {
		program("scripts/lib/read.mjs", body);
		const r = await run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("outside fromEnv(): scripts/lib/read.mjs:1.");
	});

	it("FAILs a destructuring read wrapped over lines at the line naming the variable (#7587)", async () => {
		program(
			"scripts/lib/read.mjs",
			"const {\n\tHOME,\n\tCLAUDE_CODE_SESSION_ID,\n} = process.env;\n",
		);
		const r = await run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("outside fromEnv(): scripts/lib/read.mjs:3.");
	});

	it("FAILs a raw read in a skill's script", async () => {
		program(".claude/skills/x/scripts/mark.js", RAW);
		const r = await run();
		expect(r.status).toBe(1);
		expect(r.out).toContain(".claude/skills/x/scripts/mark.js:1.");
	});

	it("passes fromEnv(), a delete, a write, a child-env key, a dropping destructure, a comment, a test and lib/session-id.js itself", async () => {
		program("scripts/on.js", ON_PRIMITIVE);
		program("scripts/forget.js", "delete env.CLAUDE_CODE_SESSION_ID;\n");
		program("scripts/set.js", 'childEnv.CLAUDE_CODE_SESSION_ID = "s";\n');
		program(
			"scripts/child.js",
			'spawn("x", { env: { CLAUDE_CODE_SESSION_ID: "s" } });\n',
		);
		program(
			"scripts/child-wrapped.js",
			'spawn("x", {\n\tenv: {\n\t\tCLAUDE_CODE_SESSION_ID: "s",\n\t},\n});\n',
		);
		program(
			"scripts/drop.js",
			"const { CLAUDE_CODE_SESSION_ID: _, ...rest } = env;\n",
		);
		program(
			"scripts/drop-wrapped.js",
			"const {\n\tCLAUDE_CODE_SESSION_ID: _,\n\t...rest\n} = env;\n",
		);
		program(
			"scripts/child-shorthand.js",
			'spawn("x", { env: { CLAUDE_CODE_SESSION_ID } });\n',
		);
		program(
			"scripts/drop-param.js",
			"const rest = ({ CLAUDE_CODE_SESSION_ID: _, ...r }) => r;\n",
		);
		program("scripts/cites.js", "/* process.env.CLAUDE_CODE_SESSION_ID */\n");
		program("scripts/raw.test.js", RAW);
		program("scripts/lib/session-id.js", RAW);
		const r = await run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"OK: 11 program(s), no CLAUDE_CODE_SESSION_ID read outside fromEnv().",
		);
	});
});

describe("the shipped copy, in an adopter with no typescript", () => {
	let cache: string;
	beforeAll(() => {
		cache = fs.mkdtempSync(path.join(os.tmpdir(), "session-id-reads-plugin-"));
		copyRequireClosure(cache, path.resolve(__dirname, ".."), [
			"scripts/check-session-id-reads.mts",
		]);
	});
	afterAll(() => fs.rmSync(cache, { recursive: true, force: true }));

	it("warns that it did not judge destructured reads, still failing a member read (#7587)", () => {
		program("scripts/raw.js", RAW);
		program(
			"scripts/param.js",
			"const owner = ({ CLAUDE_CODE_SESSION_ID: id }) => id;\n",
		);

		const r = spawned(
			path.join(cache, "scripts", "check-session-id-reads.mts"),
			[],
			root,
		);
		const out = `${r.stdout}${r.stderr}`;

		expect(r.exit).toBe(1);
		expect(out).toContain(
			`WARN did not judge destructured reads: typescript is not installed in ${root}`,
		);
		expect(out).toContain("outside fromEnv(): scripts/raw.js:1.");
		expect(out).not.toContain("scripts/param.js");
	});

	it("loads no typescript for a tree that never names the variable, where a tree naming it warns (#7587)", () => {
		program("scripts/on.js", "const home = process.env.HOME;\n");

		const r = spawned(
			path.join(cache, "scripts", "check-session-id-reads.mts"),
			[],
			root,
		);

		const out = `${r.stdout}${r.stderr}`;
		expect(r.exit).toBe(0);
		expect(out).toContain(
			"OK: 1 program(s), no CLAUDE_CODE_SESSION_ID read outside fromEnv().",
		);
		expect(out).not.toContain("did not judge");
	});
});
