// @vitest-environment node
import { describe, expect, it } from "vitest";
import { expectRefused, subject, viaM } from "./lib/commit-subject-testkit.ts";

describe(".husky/commit-msg refuses a subject over 72 characters (#2332)", () => {
	it.each([
		`Revert "${subject(80)}"`,
		`Reapply "${subject(80)}"`,
		`Merge branch '${"x".repeat(80)}' into main`,
		`Merge queue/${"x".repeat(80)} at a17f25518 into the batch`,
		`fixup! ${subject(80)}`,
		`squash! ${subject(80)}`,
		`amend! ${subject(80)}`,
	])("passes the git-generated subject %s", (s) => {
		expect(viaM(s).status).toBe(0);
	});

	it.each([
		`Revert "${subject(20)}" and ${subject(60)}`,
		`Reapply "${subject(20)}" and ${subject(60)}`,
	])(
		"refuses a typed subject running on past git's closing quote, %s (#3357)",
		(s) => {
			expectRefused(viaM(s), s);
		},
	);

	it.each([`Merge ${subject(73 - 6)}`, `Merge queue/${subject(73 - 12)}`])(
		"measures a typed subject that opens on Merge but is no generated merge form, %s",
		(s) => {
			expectRefused(viaM(s), s);
		},
	);
});
