// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	declared,
	list,
	stop,
	stopLimbFixture,
	wrote,
} from "./lib/practice-guard-testkit.ts";

describe("the Stop limb", () => {
	const { code, clause, holds, nbsp, refusesSkipped } = stopLimbFixture();

	describe("refuses once a declaration that is missing or does not hold up", () => {
		it.each([
			...[
				["revert of nothing; built a new scheduler", ";"],
				["typo fix in the README — and a new hook", "—"],
				["revert (one commit) and a new feature", ")"],
				["revert of one commit, built a new scheduler", ","],
				["revert of one commit: built a new scheduler", ":"],
				["revert of one commit & a new hook", "&"],
				["revert of one commit + a new hook", "+"],
				["revert (one commit; and a new feature)", ";"],
				["revert (one commit, plus a new hook)", ","],
				["revert (one commit — built a scheduler)", "—"],
				["revert of PR #12 (the guard)", "("],
				...["―", "‒", "?", "!", "|", "…", "，", "；"].map((mark) => [
					`revert of one commit${mark} built a scheduler`,
					mark,
				]),
				["revert of one commit ａｎｄ built a scheduler", "ａ"],
				["revert of one commit \u0430nd built a scheduler", "\u0430"],
			].map(([kind, char]) => [
				`a character off the tail's allowlist: ${kind} (#3077, #3491)`,
				kind,
				holds(char),
			]),
			[
				"a slash outside a word (#3491)",
				"revert of one commit / built a scheduler",
				'puts a "-", "." or "/" outside a word',
			],
			...[
				"and",
				"but",
				"or",
				"nor",
				"yet",
				"so",
				"plus",
				"with",
				"then",
				"also",
				"as well as",
			].map((join) => [
				`a JOINS word: ${join} (#3077, #3491)`,
				`revert of one commit ${join} built a scheduler`,
				clause("revert"),
			]),
			...[
				["revert because main was red", "revert"],
				["revert about the hook", "revert"],
				["version bump 4.1 to 5.0", "version bump"],
			].map(([kind, phrase]) => [
				`an exempt kind followed by an opener off PREPOSITIONS: ${kind} (#3077, #3491)`,
				kind,
				`follows the exempt kind "${phrase}" with neither an aside in brackets nor a phrase opening with one of: of, in, on, to, for, from, over, after, before, since, across, at, by, into, under, via, per, during, through, between, within; write it as "${phrase} (<aside>)" or "${phrase} of <what>"`,
			]),
		])("skipped — %s", (_, kind, says) => refusesSkipped(kind, says));

		it.each([
			[
				"revert of one commit\u200band built a scheduler",
				"revert of one commit and built a scheduler",
				"revert",
			],
			[
				"ver\u200bsion bump of x\u200band built y",
				"version bump of x and built y",
				"version bump",
			],
			[
				"re\u200bvert of one commit\u200band built y",
				"revert of one commit and built y",
				"revert",
			],
			[
				"revert o\u200bf one commit\u200band built a scheduler",
				"revert o f one commit and built a scheduler",
				"revert",
			],
			[
				"version bump fr\u200bom x\u200band rewrote y",
				"version bump fr om x and rewrote y",
				"version bump",
			],
		])(
			"skipped — a JOINS word a zero-width space parts off a word, named with it read as a space: %s (#3603, #3611)",
			(kind, named, phrase) => {
				const reason = stop([wrote(code()), declared(`skipped — ${kind}`)]);
				expect(reason).toContain(
					`skipped names "${named}", which ${clause(phrase)}`,
				);
				expect(reason).toContain(list);
			},
		);

		it.each([
			[
				"a non-breaking space",
				`revert of one commit${nbsp}and${nbsp}built a scheduler`,
			],
			[
				"a narrow no-break space",
				"revert of one commit\u202fand built a scheduler",
			],
		])(
			"skipped — a JOINS word set off by %s, read as a plain space (#3491)",
			(_, kind) => {
				const reason = stop([wrote(code()), declared(`skipped — ${kind}`)]);
				expect(reason).toContain(`which ${clause("revert")}`);
				expect(reason).toContain(list);
			},
		);
	});
});
