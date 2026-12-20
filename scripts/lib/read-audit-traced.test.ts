// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { noop } from "./noop.js";
import { readAudits } from "./read-audit.js";
import {
	checkout,
	dirs,
	doubtOf,
	fakeClock,
	leftPipes,
	quoted,
	READS_SETTINGS,
	readsOf,
	readsTraced,
	runAudited,
	runsTool,
	STRACE,
	stubTool,
	TEST_FILE,
} from "./read-audit-testkit.ts";
import { awaitCopied } from "./read-audit-trace.js";

describe("waiting out a traced child's copied output (#5218)", () => {
	const fail = (code: string) => Object.assign(new Error(code), { code });
	const fifos = (reads: Record<string, number>) => {
		const unlinked: string[] = [];
		const probed: string[] = [];
		const io = {
			openSync: (abs: string) => {
				probed.push(abs);
				if (!(abs in reads)) throw fail("ENOENT");
				if (reads[abs]-- > 0) return 7;
				throw fail("ENXIO");
			},
			closeSync: noop,
			unlinkSync: (abs: string) => {
				unlinked.push(abs);
				delete reads[abs];
			},
		};
		return { io, unlinked, probed };
	};

	it("returns at once on outputs already copied, and probes only the outputs it is named", () => {
		const clock = fakeClock();
		const { io, probed } = fifos({});
		awaitCopied("/t", [2], io, clock);
		expect(clock.t).toBe(0);
		expect(probed).toEqual(["/t.2"]);
	});

	it("waits while a pipe has its reader, and removes one whose reader is gone", () => {
		const clock = fakeClock();
		const { io, unlinked } = fifos({ "/t.1": 0, "/t.2": 3 });
		awaitCopied("/t", [1, 2], io, clock);
		expect(clock.t).toBe(15);
		expect(unlinked).toEqual(["/t.1", "/t.2"]);
	});

	it("gives up at its ceiling on a pipe whose reader stays", () => {
		const clock = fakeClock();
		const { io } = fifos({ "/t.1": Number.POSITIVE_INFINITY });
		awaitCopied("/t", [1], io, clock);
		expect(clock.t).toBe(2000);
	});
});

describe.skipIf(!STRACE)("a child run under the tracer (#4966)", () => {
	// guess, #5218
	const Rounds = 20;
	const interleaved = Array.from(
		{ length: Rounds },
		(_, i) => `child${i}\nparent${i}\n`,
	).join("");

	it("keeps the reads of a file whose stub reads nothing of the checkout, and holds the file a stub does read", () => {
		const root = checkout();
		const quiet = readsTraced(
			root,
			runsTool(root, stubTool("#!/bin/sh\necho '{}'\n")),
		);
		expect(readsOf(quiet).files).not.toContain(".claude/settings.json");
		const loud = readsTraced(root, runsTool(root, stubTool(READS_SETTINGS)));
		expect(readsOf(loud).files).toContain(".claude/settings.json");
	});

	it("holds what an inline shell reads from a directory it moved to, finds absent, and lists", () => {
		const root = checkout();
		const script =
			"cd scripts && cat lib/hooks.js >/dev/null; test -e nope.txt; ls ../.claude/skills >/dev/null";
		const audit = readsTraced(
			root,
			`require("node:child_process").execSync(${quoted(script)}, { cwd: ${quoted(root)} });`,
		);
		expect(readsOf(audit).files).toContain("scripts/lib/hooks.js");
		expect(readsOf(audit).absent).toContain("scripts/nope.txt");
		expect(readsOf(audit).trees).toEqual([".claude/skills"]);
	});

	it("holds a checkout file read through a link from outside it", () => {
		const root = checkout();
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "rda-link-"));
		dirs.push(outside);
		fs.symlinkSync(root, path.join(outside, "in"));
		const audit = readsTraced(
			root,
			`require("node:child_process").execSync(${quoted(`cat ${path.join(outside, "in/.claude/settings.json")}`)}, { cwd: ${quoted(root)} });`,
		);
		expect(readsOf(audit).files).toContain(".claude/settings.json");
	});

	it("runs a traced shell on the one CPU its spawner last ran on, where taskset is here (#5132)", () => {
		const root = checkout();
		const out = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-cpu-")),
			"n",
		);
		dirs.push(path.dirname(out));
		readsTraced(
			root,
			`require("node:child_process").execSync(${quoted(`nproc >${out}`)}, { cwd: ${quoted(root)} });`,
		);
		const cpus = fs.existsSync("/usr/bin/taskset")
			? 1
			: os.availableParallelism();
		expect(fs.readFileSync(out, "utf8")).toBe(`${cpus}\n`);
	});

	it("doubts a file a child read and then removed, which nothing is left to key", () => {
		const root = checkout();
		const audit = readsTraced(
			root,
			`require("node:child_process").execSync("cat scripts/lib/hooks.js >/dev/null; rm scripts/lib/hooks.js", { cwd: ${quoted(root)} });`,
		);
		expect(doubtOf(audit)).toMatch(/it read scripts\/lib\/hooks\.js/);
	});

	it("leaves the child the pid, exit status and signal the test would have seen", () => {
		const root = checkout();
		const audit = readsTraced(
			root,
			[
				'const cp = require("node:child_process");',
				`const at = { cwd: ${quoted(root)}, encoding: "utf8" };`,
				'const r = cp.spawnSync("sh", ["-c", "echo $$; exit 3"], at);',
				"if (r.status !== 3 || Number(r.stdout) !== r.pid) throw new Error(JSON.stringify(r));",
				// guess, #4966
				'const k = cp.spawnSync("sh", ["-c", "exec sleep 30"], { ...at, timeout: 300 });',
				'if (k.signal !== "SIGTERM") throw new Error(JSON.stringify(k));',
			].join("\n"),
		);
		expect(audit).toHaveProperty("reads");
	});

	it.each([
		[
			"a sync spawn returns",
			`for (let i = 0; i < ${Rounds}; i++) {\n\tcp.spawnSync("sh", ["-c", "echo child" + i], at);\n\tfs.writeSync(1, "parent" + i + "\\n");\n}`,
		],
		[
			"an async child's exit is delivered",
			`const run = (i) => {\n\tif (i === ${Rounds}) return;\n\tcp.spawn("sh", ["-c", "echo child" + i], at).on("exit", () => {\n\t\tfs.writeSync(1, "parent" + i + "\\n");\n\t\trun(i + 1);\n\t});\n};\nrun(0);`,
		],
	])(
		"copies out a traced child's inherited output before %s, so the spawner's next write lands after it (#5218)",
		(_, loop) => {
			const root = checkout();
			const body = [
				'const cp = require("node:child_process");',
				'const fs = require("node:fs");',
				`const at = { cwd: ${quoted(root)}, stdio: "inherit" };`,
				loop,
			].join("\n");
			const { log, stdout } = runAudited(root, TEST_FILE, body);
			expect(stdout).toBe(interleaved);
			expect(leftPipes(log)).toEqual([]);
			expect(readAudits(log, root).get(TEST_FILE)).toHaveProperty("reads");
		},
	);
});
