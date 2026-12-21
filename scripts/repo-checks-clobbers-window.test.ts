// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import {
	buildFindings,
	type Fixture,
	fixture,
	LOCK,
	NOW,
	RESULT,
	run,
	STAMP,
} from "./lib/repo-checks-testkit.ts";

describe("repo-checks: the clobbers window", () => {
	const trackerOnly = {
		contract: 1,
		founder: "F",
		tracker: "o/r",
		modules: [],
	};
	const sinceFile = ".repo-checks-since.json";
	const clobbersArgv = (f: Fixture) =>
		f
			.launched()
			.filter(([id]) => id === "clobbers")
			.map((argv) => argv.slice(1));
	const windows = (f: Fixture) => clobbersArgv(f).map(([, since]) => since);
	const at = (f: Fixture, iso: string) => run(f, { env: { WFC_NOW: iso } });

	it("passes --since 30d on a repo's first reading and keeps that reading's start beside the stamp", () => {
		const f = fixture({ config: trackerOnly });
		run(f);
		expect(clobbersArgv(f)).toEqual([["--since", "30d", "--json"]]);
		expect(
			JSON.parse(fs.readFileSync(path.join(f.common, sinceFile), "utf8")),
		).toEqual({ clobbers: new Date(NOW).toISOString() });
	});

	it("starts the next reading's window at the last reading's start, as a UTC instant", () => {
		const f = fixture({ config: trackerOnly });
		run(f);
		at(f, "2026-10-22T07:00:00Z");
		expect(windows(f)).toEqual(["30d", new Date(NOW).toISOString()]);
	});

	it("falls back to 30d on a since file that will not parse, and logs it", () => {
		const f = fixture({ config: trackerOnly });
		fs.writeFileSync(path.join(f.common, sinceFile), "{");
		run(f);
		expect(clobbersArgv(f)).toEqual([["--since", "30d", "--json"]]);
		expect(readGuardErrorsLog(f.config)).toContain(sinceFile);
	});

	const rescans = (f: Fixture) =>
		clobbersArgv(f).map((argv) =>
			argv.includes("--rescan") ? argv[argv.indexOf("--rescan") + 1] : null,
		);
	it.each([
		["SUSPECT-REVIEWED", "#1700"],
		["CLOBBERED-REVIEWED", "#4636"],
	])(
		"re-scans a %s finding's issue, whose key the standing issue leaves out (%s)",
		(tag) => {
			const f = fixture({
				config: trackerOnly,
				stubs: {
					clobbers: buildFindings(
						"clobbers",
						[`${tag}\t#34\t2026-10-01T06:00:00Z`],
						"WARN",
					),
				},
			});
			run(f);
			at(f, "2026-10-14T06:00:00Z");
			expect(rescans(f)).toEqual([null, "34"]);
		},
	);

	it("re-scans nothing on a re-scan file that will not parse, and logs it", () => {
		const f = fixture({ config: trackerOnly });
		fs.writeFileSync(path.join(f.common, ".repo-checks-rescan.json"), "{");
		run(f);
		expect(rescans(f)).toEqual([null]);
		expect(readGuardErrorsLog(f.config)).toMatch(
			/\.repo-checks-rescan\.json will not read \(.*\); nothing is re-scanned/,
		);
	});

	it("re-scans nothing on a re-scan file holding no JSON object, and logs it", () => {
		const f = fixture({ config: trackerOnly });
		fs.writeFileSync(path.join(f.common, ".repo-checks-rescan.json"), "[]");
		run(f);
		expect(rescans(f)).toEqual([null]);
		expect(readGuardErrorsLog(f.config)).toContain(
			".repo-checks-rescan.json is not a JSON object; nothing is re-scanned",
		);
	});

	it("leaves `npm run check:clobbers` scanning --all as the hand route", () => {
		const pkg = JSON.parse(
			fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
		);
		expect(pkg.scripts["check:clobbers"]).toMatch(/--all\b/);
		expect(pkg.scripts["check:clobbers"]).not.toContain("--since");
	});
});

describe("repo-checks: a fault logs one line, says so, and exits 0", () => {
	const failedOpen = (f: Fixture, r: { status: number; stderr: string }) => {
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("FAILED OPEN:");
		expect(r.stderr).toContain("the next day's reading retries");
		const log = readGuardErrorsLog(f.config).trim().split("\n");
		expect(log).toHaveLength(1);
		return log[0];
	};

	it("launches nothing on a config that will not parse", () => {
		const f = fixture();
		fs.writeFileSync(path.join(f.root, ".claude", "workflow-core.json"), "{");
		failedOpen(f, run(f));
		expect(f.launched()).toEqual([]);
	});

	it("launches nothing on a stamp it cannot read or write", () => {
		const f = fixture();
		fs.mkdirSync(path.join(f.common, STAMP));
		failedOpen(f, run(f));
		expect(f.launched()).toEqual([]);
	});

	it.skipIf(AS_ROOT)("launches nothing on a lock it cannot write", () => {
		const f = fixture();
		fs.chmodSync(f.common, 0o555);
		try {
			failedOpen(f, run(f));
		} finally {
			fs.chmodSync(f.common, 0o755);
		}
		expect(f.launched()).toEqual([]);
	});

	it("names the result it cannot write, and releases its lock", () => {
		const f = fixture();
		fs.mkdirSync(path.join(f.common, RESULT));
		expect(failedOpen(f, run(f))).toContain(RESULT);
		expect(fs.existsSync(path.join(f.common, LOCK))).toBe(false);
	});
});
