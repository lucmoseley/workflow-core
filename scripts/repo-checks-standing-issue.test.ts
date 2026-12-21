// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import {
	BROKEN_STUB,
	buildFindings,
	fixture,
	fixtureEnv,
	job,
	reading,
	readWrites,
	STANDING_TITLE,
	TRACKED,
} from "./lib/repo-checks-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("repo-checks: the standing issue (#1554)", () => {
	it("files exactly one issue on the first reading a check holds a key, labelled takes:triage and its origin, with each check's outcome, its own count and hand command", () => {
		const warn = buildFindings("roadmap-valid", ["r1"], "WARN");
		const f = fixture({
			config: TRACKED,
			stubs: {
				"digest-version": buildFindings("digest-version", ["k1", "k2"]),
				"roadmap-valid": { envelope: { ...warn.envelope, count: 3 } },
			},
		});
		reading(f, 0);
		expect(f.issues()).toEqual([
			expect.objectContaining({
				title: STANDING_TITLE,
				labels: [
					{ name: "takes:triage" },
					{ name: "origin:repo-checks-script" },
				],
			}),
		]);
		const body = f.issueBody.body();
		expect(body).toContain("As of 2026-10-13, 2 check(s) hold findings:");
		expect(body).toContain(
			"- `digest-version` — FAIL, 2 finding(s). List them: `node scripts/lib/resolve-core.js scripts/check-digest-version.js`",
		);
		expect(body).toContain(
			"- `roadmap-valid` — WARN, 3 finding(s). List them: `node scripts/lib/resolve-core.js scripts/check-roadmap-valid.js --tree`",
		);
		expect(body).not.toContain("digest-render");
		expect(readGuardErrorsLog(f.config)).toBe("");
	});

	it("names a BROKEN check's standing keys from its last completed reading when another check's change rewrites the body", () => {
		const f = fixture({
			config: TRACKED,
			stubs: {
				"digest-version": buildFindings("digest-version", ["k1", "k2"]),
			},
		});
		reading(f, 0);
		f.restub("digest-version", BROKEN_STUB);
		f.restub("roadmap-valid", buildFindings("roadmap-valid", ["r1"]));
		reading(f, 1);
		expect(f.issueBody.body()).toContain(
			"- `digest-version` — BROKEN at this reading; 2 finding(s) standing from its last that completed.",
		);
	});

	it("writes the dated all-clear body once every set empties, and never closes the issue", () => {
		const f = fixture({
			config: TRACKED,
			stubs: { "digest-version": buildFindings("digest-version", ["k1"]) },
		});
		reading(f, 0);
		f.restub("digest-version", buildFindings("digest-version", []));
		reading(f, 1);
		expect(f.issueBody.body()).toContain(
			"As of 2026-10-14, every check is clear: none holds a finding.",
		);
		reading(f, 2);
		expect(f.issues()).toHaveLength(1);
		expect(f.ghCalls().filter((c) => c.startsWith("issue close"))).toEqual([]);
	});

	it("files nothing on a reading where every set is empty and no issue is open", () => {
		const f = fixture({ config: TRACKED });
		reading(f, 0);
		reading(f, 1);
		expect(f.issues()).toEqual([]);
		expect(readWrites(f)).toEqual([]);
	});

	it("logs one line naming the issue and gh's error, and exits 0 where gh fails filing, and files at the next reading though nothing changed", () => {
		const f = fixture({
			config: TRACKED,
			stubs: { "digest-version": buildFindings("digest-version", ["k1"]) },
		});
		fs.writeFileSync(f.ghFails, "");
		reading(f, 0);
		const log = readGuardErrorsLog(f.config).trim().split("\n");
		expect(log).toHaveLength(1);
		expect(log[0]).toContain(`could not file or refresh "${STANDING_TITLE}"`);
		expect(log[0]).toContain("HTTP 502");
		expect(f.issues()).toEqual([]);

		fs.rmSync(f.ghFails);
		reading(f, 1);
		expect(f.issues()).toHaveLength(1);
	});

	it("leaves settled keys off the body, counting only what is left, and writes the all-clear when only they remain", () => {
		const trackerOnly = {
			contract: 1,
			founder: "F",
			tracker: "o/r",
			modules: [],
		};
		const settled = ["NO-CRITERIA\t#2", "WAIVED\t#1"];
		const f = fixture({
			config: trackerOnly,
			stubs: {
				criteria: buildFindings("criteria", [...settled, "UNVERIFIED\t#5"]),
				clobbers: buildFindings(
					"clobbers",
					[
						"CLOBBERED-REVIEWED\t#6\t2026-10-01T06:00:00Z",
						"SUSPECT-REVIEWED\t#3\t2026-10-01T06:00:00Z",
					],
					"WARN",
				),
			},
		});
		reading(f, 0);
		const body = f.issueBody.body();
		expect(body).toContain("As of 2026-10-13, 1 check(s) hold findings:");
		expect(body).toContain("- `criteria` — FAIL, 1 finding(s).");

		f.restub("criteria", buildFindings("criteria", settled, "WARN"));
		reading(f, 1);
		expect(f.issueBody.body()).toContain(
			"As of 2026-10-14, every check is clear: none holds a finding.",
		);
		expect(job(f, "criteria").keys).toEqual(settled);

		const sweep = runInProcess(
			path.join(__dirname, "check-tracker-sweep.js"),
			[],
			{ cwd: f.root, env: fixtureEnv(f, f.root, {}) },
		);
		const listed = `${sweep.stdout}${sweep.stderr}`;
		expect(listed).toContain("    WAIVED  #1");
		expect(listed).toContain("    SUSPECT-REVIEWED  #3");
		expect(listed).toContain("    CLOBBERED-REVIEWED  #6");
	});
});
