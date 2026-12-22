// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readCensusRefusal } from "./lib/census-close.js";
import {
	anchorPayloads,
	buildPrinting,
	commit,
	dir,
	editAnchors,
	git,
	gitRepoFixture,
	LIB_CORE,
	LIB_CORE_CODE,
	NAMES_IF_MANIFEST,
	run,
	startFrom,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

const SINCE = { since: "2000-01-01" };

describe("reading git rather than the working tree", () => {
	const { libCoreRepo } = gitRepoFixture();

	describe("the ticket-close census, read at each cited commit", () => {
		const commitLibCoreDataRead = () => {
			startFrom(libCoreRepo);
			anchorPayloads(undefined);
			write("docs/data.json", "{}\n");
			commit("seed the data file");
			write(
				LIB_CORE,
				`${LIB_CORE_CODE}const path = require("node:path");\nmodule.exports.at = (root) => path.join(root, "docs", "data.json");\n`,
			);
			commit("read a nested file root-relative (#42)");
		};

		it("names the reachReads drift where a cited commit gives an anchored guard a root-relative read of its own (#7820)", () => {
			commitLibCoreDataRead();
			const { refusal } = readCensusRefusal(dir, 42, SINCE);
			expect(refusal).toContain("(+docs/data.json)");
			expect(refusal).toContain(`\n  ${LIB_CORE}\n`);
			expect(refusal).toContain("--rebaseline --only reachReads");
		});

		it("names no drift once the row's own re-anchor, under another ticket, records the read (#7820)", () => {
			commitLibCoreDataRead();
			expect(run("--rebaseline", "--only", LIB_CORE, "--no-claim").status).toBe(
				0,
			);
			commit("re-anchor the row (#43)");
			expect(readCensusRefusal(dir, 42, SINCE).refusal).toBe("");
		});

		it("builds no reach, so names no stale record, where the cited commits reach no row (#7820)", () => {
			startFrom(libCoreRepo);
			anchorPayloads(undefined);
			editAnchors((live) => {
				live.reachReads = [...live.reachReads, "docs/stale.json"];
			});
			commit("leave the record stale");
			write("notes.md", "unread\n");
			commit("write a file no row reads (#42)");
			expect(readCensusRefusal(dir, 42, SINCE).refusal).toBe("");
		});

		it("names a row whose outcome moved at the citing commit where that commit deletes a root-relative file the row's payload reads (#7813)", () => {
			startFrom(libCoreRepo);
			write("scripts/lib/shell-parse.js", NAMES_IF_MANIFEST);
			write(".claude-plugin/plugin.json", "{}\n");
			anchorPayloads([
				{
					name: "named",
					...buildPrinting(
						'require("./scripts/lib/shell-parse.js").name() === "named" ? "named" : ""',
					),
				},
			]);
			fs.rmSync(path.join(dir, ".claude-plugin/plugin.json"));
			commit("delete the plugin manifest (#42)");
			expect(readCensusRefusal(dir, 42, SINCE).refusal).toContain(
				`  ${LIB_CORE} at ${git("rev-parse", "HEAD").trim().slice(0, 9)}: outcome-moved: named `,
			);
		});
	});
});
