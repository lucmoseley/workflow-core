// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildSubject,
	commitWithM,
	expectRefused,
} from "./lib/commit-subject-testkit.ts";

describe(".husky/commit-msg refuses a subject over 72 characters (#2332)", () => {
	it.each([
		`Revert "${buildSubject(80)}"`,
		`Reapply "${buildSubject(80)}"`,
		`Merge branch '${"x".repeat(80)}' into main`,
		`Merge queue/${"x".repeat(80)} at a17f25518 into the batch`,
		`fixup! ${buildSubject(80)}`,
		`squash! ${buildSubject(80)}`,
		`amend! ${buildSubject(80)}`,
	])("passes the git-generated subject %s", (s) => {
		expect(commitWithM(s).status).toBe(0);
	});

	it.each([
		`Revert "${buildSubject(20)}" and ${buildSubject(60)}`,
		`Reapply "${buildSubject(20)}" and ${buildSubject(60)}`,
	])(
		"refuses a typed subject running on past git's closing quote, %s (#3357)",
		(s) => {
			expectRefused(commitWithM(s), s);
		},
	);

	it.each([
		`Merge ${buildSubject(73 - 6)}`,
		`Merge queue/${buildSubject(73 - 12)}`,
	])(
		"measures a typed subject that opens on Merge but is no generated merge form, %s",
		(s) => {
			expectRefused(commitWithM(s), s);
		},
	);
});
