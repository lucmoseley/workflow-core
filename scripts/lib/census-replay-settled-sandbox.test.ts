// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { payloadsOf, replaySettled } from "./census-replay.mts";
import {
	buildEchoing,
	commit,
	dir,
	named,
	replay,
	shaOf,
} from "./census-replay-testkit.ts";
import { NO_CEILING } from "./git-ceiling.js";

describe("replaySettled (#7020)", () => {
	it("fills $TREE and $STATE in stdin, env and files, the same paths on both sides", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const script = `const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write([input.cwd === process.cwd(), process.env.WHERE === process.env.CLAUDE_PROJECT_DIR, fs.readFileSync(process.env.NOTE, "utf8")].join(" "));`;
		expect(
			replay([
				buildEchoing("paths", script, {
					stdin: { cwd: "$TREE" },
					env: { WHERE: "$TREE", NOTE: "$STATE/note.txt" },
					files: { "note.txt": "at $TREE" },
				}),
			]),
		).toEqual({});
	});

	it("gives a payload the same $STATE at the commit as at its anchor, whatever rows run beside it, the pair of 'names only the payloads whose stdout moved' (#7857)", () => {
		commit("scripts/a.txt", "1\n");
		const first = shaOf("HEAD");
		commit("scripts/a.txt", "2\n");
		commit("scripts/b.txt", "1\n");
		const quote = buildEchoing(
			"quote",
			"process.stdout.write(process.env.AT)",
			{
				env: { AT: "$STATE" },
			},
		);
		const steady = buildEchoing("steady", 'process.stdout.write("same")');
		expect(
			named(
				replaySettled(
					dir,
					{ sha: shaOf("HEAD"), rev: "HEAD" },
					{
						"scripts/first.js": {
							anchor: first,
							payloads: payloadsOf("scripts/first.js", [steady]),
						},
						"scripts/second.js": {
							anchor: shaOf("HEAD^"),
							payloads: payloadsOf("scripts/second.js", [quote]),
						},
					},
					{ ceiling: NO_CEILING },
				).moved,
			),
		).toEqual({});
	});

	it("writes a file opening on #! executable, a stub a payload's env can name (#7476)", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const runStub = `const r = require("node:child_process").spawnSync(process.env.STUB, { encoding: "utf8" });
process.stdout.write(String(r.error?.code ?? r.stdout));`;
		expect(
			replay([
				buildEchoing("stub", runStub, {
					env: { STUB: "$STATE/bin/stub" },
					files: { "bin/stub": "#!/bin/sh\ncat $TREE/scripts/a.txt\n" },
				}),
				buildEchoing("plain", runStub, {
					env: { STUB: "$STATE/bin/plain" },
					files: { "bin/plain": "cat $TREE/scripts/a.txt\n" },
				}),
			]),
		).toEqual({ "scripts/guard.js": ["stub"] });
	});

	it("gives each payload a fresh state directory on each side", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const latch = `const fs = require("node:fs"), p = process.env.TMPDIR + "/latch";
process.stdout.write(fs.existsSync(p) ? "latched" : "first"); fs.writeFileSync(p, "");`;
		expect(
			replay([buildEchoing("one", latch), buildEchoing("two", latch)]),
		).toEqual({});
	});

	it("leaves no clone of its own behind", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		replay([buildEchoing("a", "1")]);
		expect(
			fs
				.readdirSync(os.tmpdir())
				.filter((b) => b.startsWith(`census-replay-${process.pid}-`)),
		).toEqual([]);
	});
});
