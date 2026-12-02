// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SPEC } from "./check-commit-message-closes.js";
import { checkInProcess } from "./lib/check.js";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { registerTempCleanup } from "./lib/precommit-gate-harness.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCANNER = path.join(__dirname, "check-commit-message-closes.js");

const temps = registerTempCleanup();

function messageFile(message: string) {
	const dir = mkScratchDir("closing-keyword-");
	temps.push(dir);
	const file = path.join(dir, "COMMIT_EDITMSG");
	fs.writeFileSync(file, message);
	return file;
}

beforeEach(() => {
	vi.stubEnv("GIT_EDITOR", "vi");
});

async function scanFile(file: string) {
	const { exit, stderr } = await checkInProcess(SPEC, [file, "test"], {
		script: SCANNER,
	});
	return { code: exit, output: stderr };
}

const scan = (message: string) => scanFile(messageFile(message));

describe("check-commit-message-closes.js (#138)", () => {
	it.each([
		["Fixes #12 do a thing\n", "Fixes #12"],
		["Closed #12\n", "Closed #12"],
		["resolve #12\n", "resolve #12"],
		["do a thing\n\nCloses: #12\n", "Closes: #12"],
		[
			"do it\n\nFixed lucmoseley/workflow-core-tracker#7\n",
			"Fixed lucmoseley/workflow-core-tracker#7",
		],
		[
			"do it\n\nresolves https://github.com/lucmoseley/workflow-core-tracker/issues/7\n",
			"resolves https://github.com/lucmoseley/workflow-core-tracker/issues/7",
		],
	])("refuses %j, naming what matched", async (message, matched) => {
		const r = await scan(message as string);
		expect(r.code).toBe(1);
		expect(r.output).toContain(`What matched: \`${matched}\``);
	});

	it.each([
		["a non-closing reference", "Refs #12 do a thing\n"],
		["a word ending in a keyword", "postfixes #12 nothing\n"],
		["git's own template block", "do it\n# Fixes #12 in a template line\n"],
		[
			"the --verbose diff below the scissors line",
			"do it\n# ------------------------ >8 ------------------------\ndiff --git a/x b/x\n+Fixes #12\n",
		],
		[
			"a revert's quoted subject",
			'Revert "Fixes #77 add g"\n\nThis reverts commit abc.\n',
		],
	])("passes %s", async (_name, message) => {
		expect((await scan(message as string)).code).toBe(0);
	});

	it("is BROKEN, exit 2, on a message file it cannot read", async () => {
		const r = await scanFile("/nonexistent/COMMIT_EDITMSG");
		expect(r.code).toBe(2);
		expect(r.output).toContain(
			"BROKEN: test: cannot read the commit message file",
		);
		expect(r.output).toContain("Refusing rather than passing a message");
	});
});

describe("as the hooks run it", () => {
	it("refuses a closing message on stderr with exit 1", async () => {
		const r = await scan("Fixes #12 do a thing\n");
		expect(r.code).toBe(1);
		expect(r.output).toContain("test: this commit message closes an issue");
		expect(r.output).toContain("What matched: `Fixes #12`");
		expect(r.output).toContain(
			"Rewrite the message with a non-closing reference and commit again.",
		);
		expect(r.output).toContain("FAIL: 1 closing keyword(s)");
	});

	it("passes a clean message with exit 0 and its OK line", async () => {
		expect(await scan("Refs #12 do a thing\n")).toEqual({
			code: 0,
			output: "OK: no closing keyword in the message.\n",
		});
	});

	it.each([
		["-m or -F (no editor), keeping it as the subject, so refuses", ":", 1],
		["the editor, dropping it as a comment, so passes", "vi", 0],
	])(
		"reads a #N line as git records it on %s (#3075)",
		async (_, editor, code) => {
			vi.stubEnv("GIT_EDITOR", editor as string);
			expect((await scan("#3 Fixes #12 do a thing\n")).code).toBe(code);
		},
	);

	it("refuses a third argument with its usage and exit 2", () => {
		const r = runInProcess(SCANNER, ["a", "b", "c"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("at most two arguments.");
		expect(r.stderr).toContain("usage: node check-commit-message-closes.js");
	});

	it("refuses an unknown flag with its usage and exit 2, not a stack trace", () => {
		const r = runInProcess(SCANNER, ["--bogus"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unknown flag: --bogus");
		expect(r.stderr).toContain("usage: node check-commit-message-closes.js");
		expect(r.stderr).not.toContain("    at ");
	});
});
