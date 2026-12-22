// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import {
	anchorPayloads,
	BASELINE,
	commit,
	gitRepoFixture,
	LIB_CORE,
	run,
	startFrom,
	WORDS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { libCoreRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		describe("a row's payloads replay where an unhashed input changed (#7020)", () => {
			it("reports BROKEN on a payload with no argv", () => {
				startFrom(libCoreRepo);
				anchorPayloads([{ name: "word", stdin: "" }]);
				write(WORDS, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(2);
				expect(r.out).toMatch(/BROKEN/);
				expect(r.out).toContain(
					`${LIB_CORE}'s payload 1 (word) has no argv of strings (a row's payloads are a list of { name, argv, stdin, env?, files?, mask? }:`,
				);
				expect(r.out).toContain(`Fix the payload in ${BASELINE}.`);
			});

			it("reports BROKEN at the commit writing a shell payload that names no program, though no commit reaches it (#7884)", () => {
				startFrom(libCoreRepo);
				anchorPayloads([
					{ name: "blind", argv: ["sh", "-c", "echo hi"], stdin: "" },
				]);
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(2);
				expect(r.out).toContain(
					`${LIB_CORE}'s payload 1 (blind) runs a shell naming no program path`,
				);
			});

			it("reports a replay the ceiling cut short, naming the rows it never replayed (#7795)", () => {
				startFrom(libCoreRepo);
				anchorPayloads([
					{
						name: "slow",
						argv: [
							"node",
							"-e",
							'const w = require("./scripts/lib/words.json").word; if (w === "two") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000); process.stdout.write(w);',
						],
						stdin: "",
					},
				]);
				write(WORDS, '{ "word": "two" }\n');
				commit("change the data");
				vi.stubEnv("WFC_TOUCHED_BY_CEILING_MS", "3000");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain("passed its ceiling");
				expect(r.out).not.toContain("nothing it found is reported");
				expect(r.out).toContain(
					`GUARD-OUTPUT-UNREPLAYED  ${LIB_CORE}'s payloads did not replay before the ceiling, so whether its output moved went unchecked.`,
				);
				expect(r.out).toContain(
					"WFC_TOUCHED_BY_CEILING_MS=6000 node scripts/check-instruction-surface.js --touched-by HEAD",
				);
			});

			it("warns of a reached row with no payloads as unchecked, naming where to give it payloads (#7746)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write(WORDS, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					`GUARD-OUTPUT-UNCHECKED  ${LIB_CORE} carries no payloads to replay, so whether its output moved through ${WORDS} went unchecked.`,
				);
				expect(r.out).toContain(`Give ${LIB_CORE} payloads in ${BASELINE}`);
				expect(r.out).not.toContain(
					"left every guard the census measured as anchored",
				);
			});
		});
	});
});
