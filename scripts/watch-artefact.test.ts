// @vitest-environment node

import { symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { escapeRe } from "./lib/regex-group.mts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import {
	EXIT,
	paths,
	SCRIPT,
	watchRootPerCase,
} from "./lib/watch-artefact-testkit.ts";

watchRootPerCase();

describe("a bad invocation", () => {
	it.each([
		["no path", []],
		["a zero interval", ["x", "0"]],
		["a non-numeric ceiling", ["x", "1", "soon"]],
		["a zero first-write deadline", ["x", "1", "--first-write", "0"]],
		["an empty agent log", ["x", "1", "--log="]],
	])("refuses %s with exit 2, printing no verdict", async (_label, args) => {
		const r = await runInProcessAsync(SCRIPT, args);
		expect(r.status).toBe(EXIT.USAGE);
		expect(r.stdout).toBe("");
		expect(r.stderr).toMatch(/^watch-artefact: .*\n\nusage: /);
	});

	it("fails with exit 1 where the artefact path is a directory", async () => {
		const r = await runInProcessAsync(SCRIPT, [tmpdir(), "1"]);
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain("is not a regular file");
	});

	it("fails with exit 1, naming the errno, where the artefact path cannot be stat'd", async () => {
		const loop = join(paths.root, "loop.md");
		symlinkSync(loop, loop);
		const r = await runInProcessAsync(SCRIPT, [loop, "1"]);
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(r.stderr).toBe(`watch-artefact: cannot stat ${loop}: ELOOP\n`);
	});

	it.each([
		["no log", ["--no-artefact", "1"], "--no-artefact needs --log"],
		[
			"no ceiling",
			["--no-artefact", "1", "--log", "l"],
			"--no-artefact needs a ceiling",
		],
		[
			"a path",
			["--no-artefact", "x", "1", "2", "--log", "l"],
			"--no-artefact takes no artefact path",
		],
		[
			"a first-write deadline",
			["--no-artefact", "1", "--log", "l", "--first-write", "5"],
			"--no-artefact has no first write to wait on",
		],
	])(
		"refuses a log-only watch given %s, saying why",
		async (_label, args, why) => {
			const r = await runInProcessAsync(SCRIPT, args);
			expect(r.status).toBe(EXIT.USAGE);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(
				new RegExp(`^watch-artefact: ${escapeRe(why)}\n\nusage: `),
			);
		},
	);
});
