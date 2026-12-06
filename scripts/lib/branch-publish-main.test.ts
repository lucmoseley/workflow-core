// @vitest-environment node

import { describe, expect, it } from "vitest";
import { branchPublishFixture, denial } from "./branch-publish-testkit.ts";
import { readRuleText } from "./rule-text.js";

branchPublishFixture();

describe("a force-push or deletion of main is denied with the rewind rule", () => {
	it.each([
		["git push --force", "force-pushes `main`"],
		["git push -f origin main", "force-pushes `main`"],
		["git push -uf origin main", "force-pushes `main`"],
		["git push --force-with-lease origin main", "force-pushes `main`"],
		["git push --force-with-lease=main:abc origin main", "force-pushes `main`"],
		["git push origin +main", "force-pushes `main`"],
		["git push origin +HEAD:main", "force-pushes `main`"],
		["git push origin +feature-x:refs/heads/main", "force-pushes `main`"],
		["git -C ../wt push -f origin HEAD:main", "force-pushes `main`"],
		["git push origin :main", "deletes `main` on the remote"],
		["git push origin --delete main", "deletes `main` on the remote"],
		["git push --force-w origin main", "force-pushes `main`"],
		["git push --force-with=x origin main", "force-pushes `main`"],
		["git push origin --dele main", "deletes `main` on the remote"],
		["git push origin :heads/main", "deletes `main` on the remote"],
		["git push -f origin HEAD:heads/main", "force-pushes `main`"],
		[
			'flock /l -c "true\ngit push origin :main"',
			"deletes `main` on the remote",
		],
		[
			'flock /l -c "true; git push origin :main"',
			"deletes `main` on the remote",
		],
		['flock /l -c "true\ngit push --force origin main"', "force-pushes `main`"],
		['flock /l -c "true; git push --force origin main"', "force-pushes `main`"],
	])("%s is denied, naming that it %s", (command, what) => {
		const why = denial(command);
		expect(why).toContain(what);
		expect(why).toContain("force-push to `main`");
		expect(why).toContain(readRuleText("main-remote-rewind"));
	});

	it.each([
		"git push --force-with-lease --no-force-with-lease origin main",
		"git push --force-w --no-force-w origin main",
		"git push origin HEAD:heads/main",
	])("%s, forced no longer, is denied as a push to main", (command) => {
		expect(denial(command)).toContain("only the lander moves");
	});

	it.each([
		"git push -f origin spike/x",
		"git push origin +spike/x",
		"git push --dry-run -f origin main",
		"git push origin --delete feature-x",
	])("%s passes", (command) => {
		expect(denial(command)).toBeNull();
	});
});

describe("work lands through queue refs, never a push to main (#4485)", () => {
	it.each([
		"git push",
		"git push origin",
		"git push origin main",
		"git push -u origin main",
		"git push origin HEAD",
		"git push origin HEAD:main",
		"git push origin feature-x:main",
		"git push origin refs/heads/main",
		"git push --follow-tags origin main",
		"git -C ../wt push origin HEAD:main",
		"git push origin main 2>&1 | tail -4",
		'flock /l -c "true\ngit push origin main"',
		"f() { git $x origin main; }; x=push; f",
		"b=spike/x; for i in 1 2; do git push origin $b; b=main; done",
	])("%s is denied, as only the lander moves main", (command) => {
		const why = denial(command);
		expect(why).toContain("only the lander moves");
		expect(why).toContain("so it has no queue ref");
		expect(why).toContain(readRuleText("branch-publish"));
	});
});

describe("the main-branch cases a mutant must not survive (#2792)", () => {
	it.each([
		"git push origin --delete refs/heads/main",
		"git push origin :refs/heads/main",
	])("%s is denied as a deletion of main", (command) => {
		expect(denial(command)).toContain("deletes `main` on the remote");
	});
});
