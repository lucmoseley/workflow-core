// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { censusRefusal, readCensusExpiry } from "./lib/census-close.js";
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
	readAnchors,
	run,
	startFrom,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

const SINCE = { since: "2000-01-01" };

describe("reading git rather than the working tree", () => {
	const { libCoreRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		describe("a row's payloads replay where an unhashed input changed (#7020)", () => {
			it("names a row whose payload prints differently through a root file a lib reads root-relative (#7479)", () => {
				startFrom(libCoreRepo);
				write(
					"scripts/lib/shell-parse.js",
					'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.cwd();\nmodule.exports = { parseCommand: (c) => c, name: () => JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).name };\n',
				);
				write("package.json", '{ "name": "one" }\n');
				anchorPayloads([
					{
						name: "named",
						...buildPrinting('require("./scripts/lib/shell-parse.js").name()'),
					},
				]);
				write("package.json", '{ "name": "two" }\n');
				commit("rename the package");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(
					/ \(through package\.json\): census payload named prints differently at HEAD than at its anchor [0-9a-f]{9}, each with the outcome it had\./,
				);
			});

			it("names a row whose payload prints differently through a nested file a lib reads root-relative (#7592)", () => {
				startFrom(libCoreRepo);
				write(
					"scripts/lib/shell-parse.js",
					'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.cwd();\nmodule.exports = { parseCommand: (c) => c, name: () => JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8")).name };\n',
				);
				write(".claude-plugin/plugin.json", '{ "name": "one" }\n');
				anchorPayloads([
					{
						name: "named",
						...buildPrinting('require("./scripts/lib/shell-parse.js").name()'),
					},
				]);
				expect(readAnchors().reachReads).toContain(
					".claude-plugin/plugin.json",
				);
				write(".claude-plugin/plugin.json", '{ "name": "two" }\n');
				commit("rename the plugin");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(
					/ \(through \.claude-plugin\/plugin\.json\): census payload named prints differently at HEAD than at its anchor [0-9a-f]{9}, each with the outcome it had\./,
				);
			});

			it("names a row whose payload prints differently through a root-relative file the commit creates (#7592)", () => {
				startFrom(libCoreRepo);
				write("scripts/lib/shell-parse.js", NAMES_IF_MANIFEST);
				anchorPayloads([
					{
						name: "named",
						...buildPrinting('require("./scripts/lib/shell-parse.js").name()'),
					},
				]);
				write(".claude-plugin/plugin.json", "{}\n");
				commit("create the plugin manifest");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(
					/ \(through \.claude-plugin\/plugin\.json\): census payload named prints differently at HEAD than at its anchor [0-9a-f]{9}, each with the outcome it had\./,
				);
			});

			it("names a row whose payload prints differently through a root-relative file the commit deletes (#7727)", () => {
				startFrom(libCoreRepo);
				write("scripts/lib/shell-parse.js", NAMES_IF_MANIFEST);
				write(".claude-plugin/plugin.json", "{}\n");
				anchorPayloads([
					{
						name: "named",
						...buildPrinting('require("./scripts/lib/shell-parse.js").name()'),
					},
				]);
				fs.rmSync(path.join(dir, ".claude-plugin/plugin.json"));
				commit("delete the plugin manifest");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(
					/ \(through \.claude-plugin\/plugin\.json\): census payload named prints differently at HEAD than at its anchor [0-9a-f]{9}, each with the outcome it had\./,
				);
			});

			it("flags a root-relative read the anchors have not recorded, until --only reachReads records it (#7592)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write("docs/data.json", "{}\n");
				write(
					"scripts/lib/shell-parse.js",
					'const path = require("node:path");\nmodule.exports = { parseCommand: (c) => c, at: (root) => path.join(root, "docs", "data.json") };\n',
				);
				commit("read a nested file root-relative");
				const touchedBy = run("--touched-by", "HEAD");
				expect(touchedBy.out).toMatch(/REACH-READS-MOVED/);
				expect(touchedBy.out).toContain("+docs/data.json");
				expect(touchedBy.out).toContain("--rebaseline --only reachReads");
				expect(run().out).toMatch(/REACH-READS-MOVED/);
				expect(
					run("--rebaseline", "--only", "reachReads", "--no-claim").status,
				).toBe(0);
				expect(run().out).not.toMatch(/REACH-READS-MOVED/);
			});
		});
	});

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
			const expiry = readCensusExpiry(dir, 42, SINCE);
			expect(expiry.reads).toEqual({ added: ["docs/data.json"], dropped: [] });
			expect(expiry.rows).toEqual([{ rel: LIB_CORE, kind: "unanchored" }]);
			expect(censusRefusal(42, expiry)).toContain(
				"--rebaseline --only reachReads",
			);
		});

		it("names no drift once the row's own re-anchor, under another ticket, records the read (#7820)", () => {
			commitLibCoreDataRead();
			expect(run("--rebaseline", "--only", LIB_CORE, "--no-claim").status).toBe(
				0,
			);
			commit("re-anchor the row (#43)");
			expect(readCensusExpiry(dir, 42, SINCE)).toEqual({
				rows: [],
				reads: null,
				reworded: [],
			});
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
			expect(readCensusExpiry(dir, 42, SINCE)).toEqual({
				rows: [],
				reads: null,
				reworded: [],
			});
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
			expect(readCensusExpiry(dir, 42, SINCE).rows).toEqual([
				{
					rel: LIB_CORE,
					kind: "moved",
					sha: git("rev-parse", "HEAD").trim(),
					why: "outcome-moved",
					moved: [expect.objectContaining({ name: "named" })],
				},
			]);
		});
	});
});
