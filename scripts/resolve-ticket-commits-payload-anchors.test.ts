// @vitest-environment node
// #7986

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll } from "./lib/arbiter-testkit.ts";
import {
	ANCHORS_REL,
	anchoredWords,
	JS_GUARD,
	PRINTER,
	repos,
	run,
	sb,
	setUp,
	untouched,
	WORDS,
	write,
} from "./lib/resolve-ticket-commits-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		it("skips, saying so, where a payload is killed by a signal before it finishes (#7998) (pair: refuses, naming the replay fault)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "dying");
			write(WORDS, '{ "word": "two" }\n');
			commitAll(sb, "Change the word (#534)");
			const r = run([]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("#534: census check skipped — ");
			expect(r.stdout).toContain("did not finish");
		});

		it('passes where only a past copy of the anchors was malformed, HEAD\'s sound (#7998) (pair: "refuses a close over the committed anchors")', () => {
			setUp({ parentLabels: null });
			anchoredWords();
			const sound = fs.readFileSync(path.join(sb.repo, ANCHORS_REL), "utf8");
			write(ANCHORS_REL, "{ not json");
			commitAll(sb, "Break the anchors (#534)");
			write(ANCHORS_REL, sound);
			write(WORDS, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Mend the anchors and change an unread key (#534)");
			const r = run([]);
			expect(r.stderr).not.toContain("census check cannot run");
			expect(r.status).toBe(0);
		});

		it("refuses a payload's moved output where the commit's parent held malformed anchors (#7998) (pair: \"passes where only a past copy of the anchors was malformed\")", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			const sound = fs.readFileSync(path.join(sb.repo, ANCHORS_REL), "utf8");
			write(ANCHORS_REL, "{ not json");
			commitAll(sb, "Break the anchors (#534)");
			write(ANCHORS_REL, sound);
			write(WORDS, '{ "word": "", "unread": 1 }\n');
			commitAll(sb, "Mend the anchors and change the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${JS_GUARD} at `);
			untouched();
		});

		it("refuses a close whose commit changed only the program a payload runs, naming the row and the payload", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "printer");
			write(PRINTER, "process.exit(3);\n");
			commitAll(sb, "Change the printer (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${JS_GUARD} at `);
			expect(r.stderr).toContain(
				"outcome-moved: word exit 0, stdout at its parent, exit 3, no stdout now",
			);
			expect(r.stderr).toContain(`rewrite its verdict in ${ANCHORS_REL}`);
			untouched();
		});

		it("passes where the commit changed the data file but no payload's output", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(WORDS, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread field (#534)");
			expect(run([]).status).toBe(0);
		});
	});
});
