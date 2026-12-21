// @vitest-environment node
// #7986

import { describe, expect, it } from "vitest";
import { commitAll } from "./lib/arbiter-testkit.ts";
import { openMergeIn } from "./lib/repo-tree-testkit.ts";
import {
	anchoredWords,
	JS_GUARD,
	run,
	sb,
	setUp,
	WORDS,
	write,
} from "./lib/resolve-ticket-commits-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		describe("at a merge that cites the ticket (#8318)", () => {
			const closeAtMerge = (
				rel: string,
				{ merged, resolved = merged }: { merged: string; resolved?: string },
			) => {
				setUp({ parentLabels: null });
				anchoredWords();
				openMergeIn(sb.repo, {
					onSide: () => {
						write(rel, merged);
						commitAll(sb, "Change the side (#77)");
					},
					onMain: () => {
						write("README.md", "two\n");
						commitAll(sb, "Move main on (#77)");
					},
				});
				write(rel, resolved);
				commitAll(sb, "Merge the side (#534)");
				return run([]);
			};
			const silent = '{ "word": "", "unread": 1 }\n';

			it.each([
				["through a file the digest leaves out", WORDS, silent],
				["through its own code", JS_GUARD, 'process.stdout.write("");\n'],
			])(
				"passes one that brought in a merged branch's move %s",
				(_how, rel, merged) => {
					const r = closeAtMerge(rel, { merged });
					expect(r.status, r.stderr).toBe(0);
				},
			);

			it("refuses one that moved the row itself (pair: passes one that brought in a merged branch's move)", () => {
				const r = closeAtMerge(WORDS, {
					merged: '{ "word": "one", "unread": 2 }\n',
					resolved: silent,
				});
				expect(r.status).toBe(2);
				expect(r.stderr).toContain("outcome-moved: word exit 0, stdout");
			});
		});
	});
});
