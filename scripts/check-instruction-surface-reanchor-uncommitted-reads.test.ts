// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	commit,
	dir,
	expectUncommittedRefused,
	git,
	gitRepoFixture,
	LIB_CORE,
	NAMES_IF_MANIFEST,
	run,
	startFrom,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { libCoreRepo } = gitRepoFixture();

	describe("a re-anchor before the change it measures commits (#7348)", () => {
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
	});
});
