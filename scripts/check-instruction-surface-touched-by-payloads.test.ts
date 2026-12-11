// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BASELINE,
	commitIn,
	dir,
	gitRepoFixture,
	LIB_CORE,
	run,
	startFrom,
	surfaceDirFixture,
	TAKES_LABEL,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

surfaceDirFixture();

describe("reading git rather than the working tree", () => {
	const { libCoreRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		const commit = (msg: string) => commitIn(dir, msg);

		describe("a row's payloads replay where an unhashed input changed (#7020)", () => {
			const Words = "scripts/lib/words.json";
			const buildPrinting = (expr: string) => ({
				argv: ["node", "-e", `process.stdout.write(String(${expr}))`],
				stdin: "",
			});
			const anchorPayloads = (payloads: unknown) => {
				write(
					TAKES_LABEL,
					'const { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: "List what you tried, " + word };\n',
				);
				write(Words, '{ "word": "one" }\n');
				run("--rebaseline", "--no-claim");
				const live = JSON.parse(
					fs.readFileSync(path.join(dir, BASELINE), "utf8"),
				);
				live.guards[LIB_CORE].payloads = payloads;
				write(BASELINE, JSON.stringify(live, null, "\t"));
				commit("anchor");
			};
			const payloadSet = [
				{
					name: "word",
					...buildPrinting('require("./scripts/lib/words.json").word'),
				},
				{
					name: "parsed",
					...buildPrinting(
						'require("./scripts/lib/shell-parse.js").parseCommand("x")',
					),
				},
			];

			it("names a row whose payload prints differently through a data file it requires", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(Words, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(
					/GUARD-OUTPUT-MOVED\s+scripts\/lib\/issue-create-label\.js/,
				);
				expect(r.out).toContain(
					`payload word prints differently at HEAD than at its parent, through ${Words}`,
				);
				expect(r.out).not.toMatch(/GUARD-CHANGED/);
				expect(r.out).toContain("no re-anchor is owed");
			});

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
				expect(r.out).toContain(
					"payload named prints differently at HEAD than at its parent, through package.json",
				);
			});

			it("names a row whose payload prints differently through the program its argv runs (#7479)", () => {
				startFrom(libCoreRepo);
				write(
					"scripts/run-payload.js",
					'const { say } = require("./lib/run-kit.js");\nprocess.stdout.write(say());\n',
				);
				write(
					"scripts/lib/run-kit.js",
					'module.exports = { say: () => "one" };\n',
				);
				anchorPayloads([
					{ name: "ran", argv: ["node", "scripts/run-payload.js"], stdin: "" },
				]);
				write(
					"scripts/lib/run-kit.js",
					'module.exports = { say: () => "two" };\n',
				);
				commit("change the payload's program kit");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					"payload ran prints differently at HEAD than at its parent, through scripts/lib/run-kit.js",
				);
			});

			it("names a reached row with no payloads beside an expired one (#7476)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
				write(Words, '{ "word": "two" }\n');
				commit("reword a guard and change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-one\.sh/);
				expect(r.out).toContain(
					`carries no payloads, so went unchecked: ${LIB_CORE}.`,
				);
			});

			it("replays nothing where the commit reached the row only through a lib its digest hashes", () => {
				startFrom(libCoreRepo);
				anchorPayloads([
					{
						name: "bytes",
						...buildPrinting(
							`require("node:fs").readFileSync("${TAKES_LABEL}", "utf8").length`,
						),
					},
				]);
				write(
					TAKES_LABEL,
					'// The label text.\nconst { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: "List what you tried, " + word };\n',
				);
				commit("comment the hashed lib");
				const r = run("--touched-by", "HEAD");
				expect(r.out).toMatch(/^OK: /m);
				expect(r.out).not.toMatch(/GUARD-OUTPUT-MOVED/);
			});

			it("names a row whose payload prints differently through a kit lib", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(
					"scripts/lib/shell-parse.js",
					'module.exports = { parseCommand: (c) => c + "!" };\n',
				);
				commit("change the kit lib");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					"payload parsed prints differently at HEAD than at its parent, through scripts/lib/shell-parse.js",
				);
			});

			it("says nothing where every payload prints as before", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(Words, '{ "word": "one", "unread": true }\n');
				commit("change the data unread");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(/^OK: /m);
				expect(r.out).not.toContain("went unchecked");
			});

			it("reports BROKEN on a payload with no argv", () => {
				startFrom(libCoreRepo);
				anchorPayloads([{ name: "word", stdin: "" }]);
				write(Words, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(2);
				expect(r.out).toMatch(/BROKEN/);
				expect(r.out).toContain(
					`${LIB_CORE}'s payload 1 (word) has no argv of strings (a row's payloads are a list of { name, argv, stdin, env?, files?, mask? }:`,
				);
				expect(r.out).toContain(`Fix the payload in ${BASELINE}.`);
			});

			it("names a reached row with no payloads as unchecked in its OK line (#7476)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write(Words, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					`1 row it reached only through a lib or data file the digest leaves out carries no payloads, so went unchecked: ${LIB_CORE}.`,
				);
			});
		});
	});
});
