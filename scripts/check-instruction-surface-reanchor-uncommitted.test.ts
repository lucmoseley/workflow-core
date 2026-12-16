// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	BASELINE,
	commit,
	commitGuard,
	dir,
	expectUncommittedRefused,
	git,
	gitRepoFixture,
	LIB_CORE,
	NAMES_IF_MANIFEST,
	reword,
	run,
	skillIn,
	startFrom,
	TAKES_LABEL,
	TWO_ONLY,
	write,
} from "./lib/check-instruction-surface-testkit.ts";
import { escapeRe } from "./lib/regex-group.mts";
import { writeIn } from "./lib/repo-tree-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { anchoredRepo, anchoredLibCoreRepo, libCoreRepo } = gitRepoFixture();

	describe("a re-anchor before the change it measures commits (#7348)", () => {
		it.each([
			["unstaged", false],
			["staged", true],
		])(
			"refuses with a named guard's edit %s, then anchors the committed tree once it commits",
			(_how, stage) => {
				startFrom(anchoredRepo);
				reword("reworded");
				if (stage) git("add", "scripts/guard-two.sh");
				expectUncommittedRefused(TWO_ONLY, "scripts/guard-two.sh");
				expectUncommittedRefused([], "scripts/guard-two.sh");

				commitGuard("reword");
				expect(run("--rebaseline", "--no-claim", ...TWO_ONLY).status).toBe(0);
				git("commit", "-q", "-m", "re-anchor", "--", BASELINE);
				expect(run().out).not.toMatch(/GUARD-CHANGED/);
			},
		);

		it("refuses on an uncommitted lib a named core reaches", () => {
			startFrom(anchoredLibCoreRepo);
			write(
				TAKES_LABEL,
				'module.exports = { TRIED_WAY: "Say what you tried." };\n',
			);
			expectUncommittedRefused(["--only", LIB_CORE], TAKES_LABEL);
		});

		it("refuses on an uncommitted pool file the re-anchor sizes", () => {
			startFrom(anchoredRepo);
			write("CLAUDE.md", "# reworded\n");
			expectUncommittedRefused(["--only", "CLAUDE.md"], "CLAUDE.md");
		});

		it("refuses on a staged rename of a named guard, naming its old path", () => {
			startFrom(anchoredRepo);
			git("mv", "scripts/guard-two.sh", "scripts/guard-moved.sh");
			expectUncommittedRefused(TWO_ONLY, "scripts/guard-two.sh");
		});

		it.each([
			["untracked", false],
			["staged", true],
		])(
			"refuses on a root-relative file a named row reads, created %s, which HEAD has no reader of (#7814)",
			(_how, stage) => {
				startFrom(libCoreRepo);
				write("scripts/lib/shell-parse.js", NAMES_IF_MANIFEST);
				anchorPayloads(undefined);
				write(".claude-plugin/plugin.json", "{}\n");
				if (stage) git("add", ".claude-plugin/plugin.json");
				expectUncommittedRefused(
					["--only", LIB_CORE],
					".claude-plugin/plugin.json",
				);
			},
		);

		it("refuses on a file a named row reads, staged then deleted from disk (#7985)", () => {
			startFrom(libCoreRepo);
			write("scripts/lib/shell-parse.js", NAMES_IF_MANIFEST);
			anchorPayloads(undefined);
			write(".claude-plugin/plugin.json", "{}\n");
			git("add", ".claude-plugin/plugin.json");
			fs.rmSync(path.join(dir, ".claude-plugin/plugin.json"));
			expectUncommittedRefused(
				["--only", LIB_CORE],
				".claude-plugin/plugin.json",
			);
		});

		it("refuses on a root-relative file a reader committed since the anchor reads, created untracked (#7814)", () => {
			startFrom(libCoreRepo);
			anchorPayloads(undefined);
			write("scripts/lib/shell-parse.js", NAMES_IF_MANIFEST);
			commit("read the plugin manifest");
			write(".claude-plugin/plugin.json", "{}\n");
			expectUncommittedRefused(
				["--only", LIB_CORE],
				".claude-plugin/plugin.json",
			);
		});

		it("re-anchors a named row past an untracked file no row reads", () => {
			startFrom(libCoreRepo);
			write("scripts/lib/shell-parse.js", NAMES_IF_MANIFEST);
			anchorPayloads(undefined);
			write(".claude-plugin/other.json", "{}\n");
			const r = run("--rebaseline", "--no-claim", "--only", LIB_CORE);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/re-anchored/);
		});

		it("refuses on an untracked skill the skills count would miss at HEAD", () => {
			startFrom(anchoredRepo);
			skillIn(dir, "gamma");
			expectUncommittedRefused(
				["--only", "skills"],
				".claude/skills/gamma/SKILL.md",
			);
		});

		it("re-anchors a named row whose inputs are committed, whatever else is dirty", () => {
			startFrom(anchoredRepo);
			writeIn(dir, "scripts/guard-one.sh", "#!/bin/sh\necho one, reworded\n");
			const r = run("--rebaseline", "--no-claim", ...TWO_ONLY);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/re-anchored/);
		});

		it("--at HEAD anchors HEAD as it stands, dirt and all", () => {
			startFrom(anchoredRepo);
			reword("reworded");
			const r = run("--rebaseline", "--no-claim", "--at", "HEAD", ...TWO_ONLY);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/re-anchored/);
		});
	});

	describe("a re-anchor of a payload that prints differently on two runs (#7980)", () => {
		it("refuses the row, naming the payload and the first differing bytes, and writes nothing", () => {
			startFrom(libCoreRepo);
			anchorPayloads([
				{
					name: "clock",
					argv: [
						"node",
						"-e",
						'process.stdout.write("at " + process.hrtime.bigint())',
					],
					stdin: "",
				},
			]);
			const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
			const r = run("--rebaseline", "--no-claim", "--only", LIB_CORE);
			expect(r.status).toBe(2);
			expect(r.out).toContain(
				"1 row(s) print differently on two runs of one payload at HEAD",
			);
			expect(r.out).toMatch(
				new RegExp(
					`${escapeRe(LIB_CORE)}'s payload clock at stdout byte \\d+, "`,
				),
			);
			expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
		});

		it("re-anchors the row once a mask blanks the varying part (pair: refuses the row)", () => {
			startFrom(libCoreRepo);
			anchorPayloads([
				{
					name: "clock",
					argv: [
						"node",
						"-e",
						'process.stdout.write("at " + process.hrtime.bigint())',
					],
					stdin: "",
					mask: ["\\d+"],
				},
			]);
			expect(run("--rebaseline", "--no-claim", "--only", LIB_CORE).status).toBe(
				0,
			);
		});
	});
});
