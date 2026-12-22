// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	buildPrinting,
	commit,
	gitRepoFixture,
	LIB_CORE,
	labelTakes,
	NEW_TRIED_OUTPUT,
	run,
	startFrom,
	TAKES_LABEL,
	TRIED_PAYLOADS,
	WORDS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { libCoreRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		describe("a row's payloads replay where an unhashed input changed (#7020)", () => {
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

			it("names a row whose payload's outcome moved through a data file it requires (#8179)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(WORDS, '{ "word": "" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(
					/GUARD-OUTPUT-MOVED\s+scripts\/lib\/issue-create-label\.js/,
				);
				expect(r.out).toMatch(
					/payload word prints differently at HEAD than at its parent, an outcome among them: word from exit 0, stdout to exit 0, no stdout, through scripts\/lib\/words\.json\./,
				);
				expect(r.out).not.toMatch(/GUARD-CHANGED/);
				expect(r.out).toContain(
					"so the anchor commit moves to the output measured",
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
				expect(r.out).toMatch(
					/ \(through scripts\/lib\/run-kit\.js\): census payload ran prints differently at HEAD than at its parent, each with the outcome it had\./,
				);
			});

			it("names a reached row with no payloads beside an expired one (#7476)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
				write(WORDS, '{ "word": "two" }\n');
				commit("reword a guard and change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-one\.sh/);
				expect(r.out).toContain(
					`GUARD-OUTPUT-UNCHECKED  ${LIB_CORE} carries no payloads to replay`,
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
				expect(r.out).toMatch(
					/ \(through scripts\/lib\/shell-parse\.js\): census payload parsed prints differently at HEAD than at its parent, each with the outcome it had\./,
				);
			});

			it("names the library its digest hashes that a reworded row moved through (#8179)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(TRIED_PAYLOADS);
				labelTakes(NEW_TRIED_OUTPUT);
				commit("reword the hashed lib");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain("moved only the wording");
				expect(r.out).toContain(`${LIB_CORE} (through ${TAKES_LABEL}): `);
			});

			it("says nothing where every payload prints as before", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(WORDS, '{ "word": "one", "unread": true }\n');
				commit("change the data unread");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(/^OK: /m);
				expect(r.out).not.toContain("went unchecked");
			});
		});
	});
});
