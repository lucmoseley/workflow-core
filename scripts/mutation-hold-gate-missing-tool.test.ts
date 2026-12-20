// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	changeLine2,
	commit,
	expectHeld,
	expectLanded,
	expectRuleAppended,
	INSTALL,
	install,
	MONEY,
	mutationHoldFixture,
	RULE,
	readRuns,
	repo,
	report,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — a missing tool (#1911)", () => {
	it.each([
		[["@stryker-mutator/core"], "@stryker-mutator/core is not installed"],
		[
			["@stryker-mutator/vitest-runner"],
			"@stryker-mutator/vitest-runner is not installed",
		],
		[
			["@stryker-mutator/core", "@stryker-mutator/vitest-runner"],
			"@stryker-mutator/core and @stryker-mutator/vitest-runner are not installed",
		],
	])(
		"refuses with the install line where %j is absent, running nothing",
		(absent, says) => {
			for (const n of absent)
				fs.rmSync(path.join(repo, "node_modules", n), { recursive: true });
			changeLine2();
			const r = commit([MONEY]);
			expectHeld(r);
			expect(r.stderr).toContain(says);
			expect(r.stderr).toContain(INSTALL);
			expectRuleAppended(r);
			expect(readRuns()).toEqual([]);
		},
	);

	it("refuses with the install line a Stryker older than the verified one, whose runner takes no pool (#5180)", () => {
		install(
			["@stryker-mutator/core", "@stryker-mutator/vitest-runner"],
			repo,
			"10.0.0",
		);
		changeLine2();
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain(
			"holds @stryker-mutator/core 10.0.0 and @stryker-mutator/vitest-runner 10.0.0",
		);
		expect(r.stderr).toContain(INSTALL);
		expect(r.stderr).not.toMatch(/(is|are) not installed in/);
		expectRuleAppended(r);
		expect(readRuns()).toEqual([]);
	});

	it("runs a Stryker later than the verified one", () => {
		install(
			["@stryker-mutator/core", "@stryker-mutator/vitest-runner"],
			repo,
			"11.0.0",
		);
		changeLine2();
		report([]);
		expectLanded(commit([MONEY]));
	});

	it("refuses a host with no vitest, saying only vitest is supported", () => {
		fs.rmSync(path.join(repo, "node_modules", "vitest"), { recursive: true });
		changeLine2();
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("supports only the vitest test runner");
		expect(r.stderr).toContain('switch "mutation" off');
		expect(r.stderr).not.toContain(INSTALL);
		expectRuleAppended(r);
		expect(readRuns()).toEqual([]);
	});

	it("names every missing tool in one refusal", () => {
		fs.rmSync(path.join(repo, "node_modules"), { recursive: true });
		changeLine2();
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain(INSTALL);
		expect(r.stderr).toContain("supports only the vitest test runner");
		expect(r.stderr.split(RULE.trim())).toHaveLength(2);
	});

	it.each([
		["app/page.js", "an undeclared path"],
		["lib/rates.json", "a declared path Stryker cannot mutate"],
	])("asks for no tool on a commit to %s, %s", (file) => {
		fs.rmSync(path.join(repo, "node_modules"), { recursive: true });
		write(file, '{"new":1}\n');
		expectLanded(commit([file]));
	});
});
