// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildToolUse,
	declared,
	FIVE_MONTHS_AGO,
	hook,
	repo,
	SIX_MONTHS_LESS_A_DAY,
	stop,
	stopLimbFixture,
	wrote,
} from "./lib/practice-guard-testkit.ts";

describe("the Stop limb", () => {
	const { code, fresh, precedent, lastDay, pluginNote } = stopLimbFixture();

	describe("passes a declaration that holds up", () => {
		it.each([
			[
				"ran — a note written this session",
				() => [wrote(path.join(repo, fresh)), declared(`ran — ${fresh}`)],
			],
			[
				"covered — a current note",
				() => [declared(`covered — \`${fresh}\`, ${FIVE_MONTHS_AGO}`)],
			],
			[
				"covered — a note on its last day before 6 months (#2601)",
				() => [declared(`covered — ${lastDay}, ${SIX_MONTHS_LESS_A_DAY}`)],
			],
			[
				"covered — the plugin's note, where the work tree has none (#5344)",
				() => [
					declared(
						`covered — docs/practice/llm-evaluation.md, ${FIVE_MONTHS_AGO}`,
					),
				],
			],
			[
				"covered — the plugin's note, by absolute path (#5294)",
				() => [declared(`covered — ${pluginNote()}, ${FIVE_MONTHS_AGO}`)],
			],
			[
				"none-fits — an on-list nearest craft",
				() => [declared("none-fits — nearest `llm-agent-design`")],
			],
			[
				"covered — design-vault's precedent path",
				() => [declared(`covered — ${precedent}, 2026-01-01`)],
			],
			[
				"ran — design-vault's precedent path",
				() => [
					wrote(path.join(repo, precedent)),
					declared(`ran — ${precedent}`),
				],
			],
		])("%s", (_, blocks) => {
			expect(stop([wrote(code()), ...blocks()])).toBeNull();
		});

		it.each([
			"typo fix",
			"a wording fix",
			"re-anchor of the census row",
			"regeneration of the digest",
			"concision cut",
			"propagating an already-settled fact",
			"revert",
			"version bump",
			"reply that only answers a question",
			"a typo or wording fix",
			"reply that only answers a question (a triage relabel)",
			"typo fix in the README",
			"wording fix to the rule",
			"propagating an already-settled fact to 4 docs",
			"version bump for the release",
			"concision cut over d2fb95fa9",
			"revert on main",
			"re-anchor after the rename",
			"regeneration from the new source",
			"version bump from 1.2 to 1.3",
			"typo fixes",
			"reverts of two commits",
			"version bumps",
			"concision cuts in practice notes",
			"re-anchor of scripts/lib/gate-sweep.js",
			"revert of #3011",
			"typo fix in the README's intro",
			"revert of the so-called fix",
			"version bump of @biomejs/biome",
			"propagating already-settled fact",
			"propagating already-settled facts",
			"reply that only answers questions",
			"typo or a wording fix",
			"reply that only answers the question",
			"a re-anchor or a regeneration",
		])(
			"skipped — %s, an exempt kind (#2601, #2806, #3077, #3491, #3594, #3603)",
			(kind) => {
				expect(stop([wrote(code()), declared(`skipped — ${kind}`)])).toBeNull();
			},
		);

		it.each([
			["a non-breaking space", "version bump of biome"],
			["a narrow no-break space", "typo fix in the README"],
		])(
			"skipped — an exempt kind set off by %s, read as a plain space (#3491)",
			(_, kind) => {
				expect(stop([wrote(code()), declared(`skipped — ${kind}`)])).toBeNull();
			},
		);

		it.each([
			"revert of\u200b one commit",
			"ver\u200bsion bump",
			"version bump of foo.\u200bbar",
			"revert o\u200bf one commit",
		])(
			"skipped — an exempt kind holding a zero-width space, which is deleted, passes: %s (#3594, #3603, #3611)",
			(kind) => {
				expect(stop([wrote(code()), declared(`skipped — ${kind}`)])).toBeNull();
			},
		);

		it("no word is in both PREPOSITIONS and JOINS (#3622)", () => {
			const source = fs.readFileSync(hook, "utf8");
			const words = (name: string) => {
				const found = source.match(
					new RegExp(`^readonly ${name}=(['"])([^'"]+)\\1$`, "m"),
				);
				if (!found)
					throw new Error(
						`no line "readonly ${name}='a|b'" (one name, quoted) in ${hook}`,
					);
				return found[2].split(/[| ]/);
			};
			const joins = new Set(words("JOINS"));
			expect(words("PREPOSITIONS").filter((word) => joins.has(word))).toEqual(
				[],
			);
		});

		it("an Edit counts as the session writing the note", () => {
			const edit = buildToolUse("Edit", { file_path: path.join(repo, fresh) });
			expect(stop([edit, declared(`ran — ${fresh}`)])).toBeNull();
		});
	});
});
