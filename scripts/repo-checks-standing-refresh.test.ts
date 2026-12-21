// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import {
	BROKEN_STUB,
	buildFindings,
	fixture,
	reading,
	TRACKED,
} from "./lib/repo-checks-testkit.ts";

describe("repo-checks: the standing issue (#1554)", () => {
	it("refreshes that same issue when a key set changes, and never files a second", () => {
		const f = fixture({
			config: TRACKED,
			stubs: { "digest-version": buildFindings("digest-version", ["k1"]) },
		});
		reading(f, 0);
		f.restub("digest-version", buildFindings("digest-version", ["k1", "k2"]));
		reading(f, 1);
		expect(f.issues()).toHaveLength(1);
		expect(f.issueBody.calls()).toEqual([
			expect.stringMatching(/^replace 1 --file /),
		]);
		expect(f.issueBody.body()).toContain("FAIL, 2 finding(s)");
	});

	it("refreshes the issue triage relabelled, found by its title, and never files a second", () => {
		const f = fixture({
			config: TRACKED,
			stubs: { "digest-version": buildFindings("digest-version", ["k1"]) },
		});
		reading(f, 0);
		const [filed] = f.issues();
		fs.writeFileSync(
			f.issuesFile,
			JSON.stringify([{ ...filed, labels: [{ name: "takes:implement" }] }]),
		);
		f.restub("digest-version", buildFindings("digest-version", ["k1", "k2"]));
		reading(f, 1);
		expect(f.issues()).toHaveLength(1);
		expect(f.issueBody.body()).toContain("FAIL, 2 finding(s)");
	});

	it("makes no tracker call where a gate switches a clear check off and no held set changed", () => {
		const governed = { ...TRACKED, modules: ["roadmap", "governance"] };
		const f = fixture({
			config: governed,
			stubs: { "digest-version": buildFindings("digest-version", ["k1"]) },
		});
		reading(f, 0);
		fs.rmSync(f.ghLog);
		fs.writeFileSync(
			path.join(f.root, ".claude", "workflow-core.json"),
			JSON.stringify(TRACKED),
		);
		reading(f, 1);
		expect(f.ghCalls()).toEqual([]);
	});

	it("makes no tracker call at all on a reading where no key set changed, a BROKEN check counting as unchanged", () => {
		const f = fixture({
			config: TRACKED,
			stubs: { "digest-version": buildFindings("digest-version", ["k1"]) },
		});
		reading(f, 0);
		fs.rmSync(f.ghLog);
		reading(f, 1);
		f.restub("digest-version", BROKEN_STUB);
		reading(f, 2);
		expect(f.ghCalls()).toEqual([]);
		expect(f.issueBody.calls()).toEqual([]);
	});

	it("rewrites the issue, never refiling it, where the landed record will not parse, and logs it", () => {
		const f = fixture({
			config: TRACKED,
			stubs: { "digest-version": buildFindings("digest-version", ["k1"]) },
		});
		reading(f, 0);
		fs.writeFileSync(path.join(f.common, ".repo-checks-issue.json"), "{");
		reading(f, 1);
		expect(f.issues()).toHaveLength(1);
		expect(readGuardErrorsLog(f.config)).toContain(".repo-checks-issue.json");
	});
});
