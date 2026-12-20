// @vitest-environment node

import { describe, it } from "vitest";
import { stopLimbFixture } from "./lib/practice-guard-testkit.ts";

describe("the Stop limb", () => {
	const { noKind, clause, refusesSkipped } = stopLimbFixture();

	describe("refuses once a declaration that is missing or does not hold up", () => {
		it.each([
			...[
				"typography system overhaul",
				"reverting nothing; built the new hook",
				"reply-driven feature build",
			].map((kind) => [
				`a word an exempt kind's stem opens: ${kind} (#2601)`,
				kind,
				noKind,
			]),
			...[
				"typo in the new scheduler design",
				"reply that rewrote the parser",
				"revert'd and built a new hook",
			].map((kind) => [
				`an invented kind opening with an exempt kind's head word: ${kind} (#2656)`,
				kind,
				noKind,
			]),
			...["typo", "propagation"].map((kind) => [
				`a bare head word, no whole kind: ${kind} (#2656)`,
				kind,
				noKind,
			]),
			...["biome version bump", "new feature and a typo fix"].map((kind) => [
				`a qualifier before the kind: ${kind} (#3491)`,
				kind,
				noKind,
			]),
			[
				'an article before "or": typo the or wording fix (#3611)',
				"typo the or wording fix",
				noKind,
			],
			...[
				["revert plus a new feature", "revert"],
				["concision cut of 400 lines plus new guard", "concision cut"],
				["revert of one commit and a new feature", "revert"],
				["version bump (and a new feature)", "version bump"],
				["revert (plus a new feature)", "revert"],
				["revert (or a new hook)", "revert"],
				["revert (but also a new hook)", "revert"],
				["revert (with a new scheduler)", "revert"],
				["revert ( and a new feature)", "revert"],
				["revert, then a new feature", "revert"],
				["revert of one commit. Also built a scheduler", "revert"],
				["revert of one commit with a new scheduler", "revert"],
				["revert of one commit but also a new hook", "revert"],
				["revert of one commit or a new hook", "revert"],
				["revert of one commit then built a new scheduler", "revert"],
				["revert of one commit also built a scheduler", "revert"],
				["reverts of two commits and a new hook", "reverts"],
				["revert of one commit 'and' built a scheduler", "revert"],
				["revert of one commit/and built a scheduler", "revert"],
				["revert of one commit.Also built a scheduler", "revert"],
				["revert of x#and built y", "revert"],
				["revert of x@and built y", "revert"],
				["revert of one commit a\u200bnd built a scheduler", "revert"],
			].map(([kind, phrase]) => [
				`an exempt kind with a second clause: ${kind} (#2806, #3077, #3491, #3594, #3603)`,
				kind,
				clause(phrase),
			]),
		])("skipped — %s", (_, kind, says) => refusesSkipped(kind, says));
	});
});
