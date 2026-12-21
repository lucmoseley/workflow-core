// @vitest-environment node
// #7986

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll } from "./lib/arbiter-testkit.ts";
import {
	ANCHORS_REL,
	anchoredWords,
	faultBesideSteady,
	GUARD_REL,
	JS_GUARD,
	readShadowRows,
	repos,
	run,
	STEADY,
	sb,
	setUp,
	untouched,
	WORDS,
	WORDS_GUARD,
	write,
	writeGuard,
	writeRow,
} from "./lib/resolve-ticket-commits-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		it("writes no shadow row where a later check refuses the close (#8253) (pair: passes a close whose commit only reworded a payload's output)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], {
				cwd: sb.repo,
			});
			write(WORDS, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			const sha = execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: sb.repo,
				encoding: "utf8",
			}).trim();
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's commit is not on origin/main");
			expect(readShadowRows().filter((row) => row.sha === sha)).toEqual([]);
			untouched();
		});

		it("passes once a later commit rewrites the row's verdict (pair: refuses a close whose commit moved a payload's outcome)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(WORDS, '{ "word": "", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			writeRow("prints nothing", sb.repo);
			commitAll(sb, "Re-measure the guard (#534)");
			expect(run([]).status).toBe(0);
		});

		it("still refuses a digest-expired row where the replay faults (pair: refuses a close whose commit moved a payload's outcome)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "faultingReplay");
			writeGuard("#!/bin/sh\necho rule one, reworded\n");
			write(WORDS, '{ "word": "two" }\n');
			commitAll(sb, "Reword the guard and the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${GUARD_REL}\n`);
			untouched();
		});

		it("refuses, naming the replay fault, where every digest-moved row replays unchanged at HEAD (#7997, #7998) (pair: still refuses a digest-expired row where the replay faults)", () => {
			setUp({ parentLabels: null });
			faultBesideSteady();
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's census check cannot run");
			expect(r.stderr).toContain(`${JS_GUARD}'s payloads is not a list`);
			expect(r.stderr).not.toContain(`  ${STEADY}`);
			untouched();
		});

		it('refuses, naming the payload fault, where the faulting row\'s own digest moved (#7996) (pair: "refuses, naming the replay fault")', () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "faultBesideSteady");
			const anchors = path.join(sb.repo, ANCHORS_REL);
			const live = JSON.parse(fs.readFileSync(anchors, "utf8"));
			live.guards[JS_GUARD].anchoredAt = execFileSync(
				"git",
				["rev-parse", "HEAD"],
				{ cwd: sb.repo, encoding: "utf8" },
			).trim();
			write(ANCHORS_REL, JSON.stringify(live, null, "\t"));
			write(JS_GUARD, `${WORDS_GUARD}process.stdout.write("!");\n`);
			commitAll(sb, "Reword the faulting guard (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's census check cannot run");
			expect(r.stderr).toContain(`${JS_GUARD}'s payloads is not a list`);
			untouched();
		});
	});
});
