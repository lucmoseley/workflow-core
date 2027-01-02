// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildPrinting,
	commit,
	gitRepoFixture,
	run,
	startFrom,
	WORDS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { buildPayloadsRepo } = gitRepoFixture();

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
			const setRepo = buildPayloadsRepo(payloadSet);

			it("names a row whose payload's outcome moved through a data file it requires (#8179)", () => {
				startFrom(setRepo);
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

			it("names a row whose payload prints differently through a kit lib", () => {
				startFrom(setRepo);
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

			it("says nothing where every payload prints as before", () => {
				startFrom(setRepo);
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
