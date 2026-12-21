// @vitest-environment node
// #7986

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { commitAll } from "./lib/arbiter-testkit.ts";
import {
	ANCHORS_REL,
	anchoredWords,
	JS_GUARD,
	readShadowRows,
	repos,
	run,
	sb,
	setUp,
	shadowLog,
	untouched,
	WORDS,
	write,
	writeRow,
} from "./lib/resolve-ticket-commits-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		it("refuses a close whose commit moved a payload's outcome, naming the row, the class, the payload and the verdict to rewrite (#8179)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(WORDS, '{ "word": "", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${JS_GUARD} at `);
			expect(r.stderr).toContain(
				"outcome-moved: word exit 0, stdout at its parent, exit 0, no stdout now",
			);
			expect(r.stderr).toContain(`rewrite its verdict in ${ANCHORS_REL}`);
			expect(r.stderr).toContain(`--rebaseline --only ${JS_GUARD}`);
			untouched();
		});

		it("refuses a close whose commit reached a row with no payloads only through such a file, naming it unchecked (#7746)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "unpaid");
			write(WORDS, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread key (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("so whether its output moved went unchecked");
			expect(r.stderr).toContain(`  ${JS_GUARD} at `);
			expect(r.stderr).toContain(`Give ${JS_GUARD} payloads in ${ANCHORS_REL}`);
			expect(r.stderr).not.toContain("--rebaseline --only");
			untouched();
		});

		it("passes once a later commit gives the row payloads its output held through (pair: refuses a close whose commit reached a row with no payloads)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "unpaid");
			write(WORDS, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread key (#534)");
			writeRow("prints one", sb.repo);
			commitAll(sb, "Give the row payloads (#534)");
			const r = run([]);
			expect(r.status).toBe(0);
		});

		it("passes a close whose commit only reworded a payload's output, writing one shadow row (#8179) (pair: refuses a close whose commit moved a payload's outcome)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(WORDS, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			const sha = execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: sb.repo,
				encoding: "utf8",
			}).trim();
			const r = run([]);
			expect(r.status).toBe(0);
			const rows = readShadowRows().filter((row) => row.sha === sha);
			expect(rows).toEqual([
				expect.objectContaining({
					sha,
					ticket: 534,
					rows: [JS_GUARD],
					libraries: [WORDS],
				}),
			]);
			expect(run([]).status).toBe(0);
			expect(readShadowRows().filter((row) => row.sha === sha)).toHaveLength(1);
		});

		it("passes a close whose shadow row it cannot write, saying so (#8179) (pair: passes a close whose commit only reworded a payload's output)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(WORDS, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			fs.mkdirSync(shadowLog(), { recursive: true });
			const r = run([]);
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("census shadow row not written (");
		});

		it("refuses a close whose commit moved the guard's own code and its wording, naming the class (#8179, #8253)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "ownWords");
			write(
				JS_GUARD,
				'const { word } = require("./lib/words.json");\nprocess.stdout.write(word + "!");\n',
			);
			commitAll(sb, "Reword the guard (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${JS_GUARD}`);
			expect(r.stderr).toContain("own-moved: word still exit 0, stdout");
			expect(r.stderr).toContain(`--rebaseline --only ${JS_GUARD}`);
			untouched();
		});
	});
});
