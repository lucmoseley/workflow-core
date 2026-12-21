// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { projectSlug } from "./lib/project-slug.js";
import {
	buildFindings,
	buildOkEnvelope,
	type Fixture,
	fixture,
	fixtureEnv,
	ids,
	job,
	RESULT,
	ROADMAP_IDS,
	ROADMAP_ONLY,
	run,
	STAMP,
} from "./lib/repo-checks-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("repo-checks: the notify report (#1553)", () => {
	const replayScript = path.join(__dirname, "replay-notify-reports.js");
	const nextDay = "2026-10-14T07:00:00Z";
	const sessionId = "11111111-2222-3333-4444-555555555555";
	const buildStubsWith = (keys: string[]) => ({
		"digest-version": buildFindings("digest-version", keys),
	});

	function readStoredReport(f: Fixture, configDir = f.config) {
		const dir = path.join(
			configDir,
			"projects",
			projectSlug(fs.realpathSync(f.root)),
			"notify-reports",
		);
		const name = fs
			.readdirSync(dir)
			.find((n) => /^repo-checks-.*\.report\.json$/.test(n));
		if (!name) throw new Error(`no repo-checks report in ${dir}`);
		const file = path.join(dir, name);
		return { dir, file, report: JSON.parse(fs.readFileSync(file, "utf8")) };
	}

	const replay = (f: Fixture, env: Record<string, string> = {}) => {
		const r = runInProcess(replayScript, ["--status"], {
			cwd: f.root,
			env: fixtureEnv(f, f.root, env),
		});
		expect(r.status).toBe(0);
		return r.stderr;
	};

	const runOk = (f: Fixture, opts: Parameters<typeof run>[1] = {}) =>
		expect(run(f, opts).status).toBe(0);

	it("names a check that gained a key, carrying 7 days, its session and one stamp per judged check", () => {
		const f = fixture({ stubs: buildStubsWith(["k1", "k2"]) });
		runOk(f, { env: { CLAUDE_CODE_SESSION_ID: sessionId } });
		const { report } = readStoredReport(f);
		expect(report.text.split("\n")).toEqual([
			expect.stringMatching(/^REPO-CHECKS \(1\) — .*2026-10-13T06:00:00\.000Z/),
			"  digest-version — 2 new finding(s), 2 standing",
			expect.stringContaining(RESULT),
		]);
		expect(report.maxAgeMs).toBe(7 * 24 * 3_600_000);
		expect(report.owner).toBe(sessionId);
		expect(Object.keys(report.stamps)).toHaveLength(3);
	});

	it("reads the main checkout from a linked worktree, landing its report where a main-checkout session start replays it (#1555)", () => {
		const f = fixture({ stubs: buildStubsWith(["k1"]) });
		const wt = path.join(f.base, "wt");
		execFileSync("git", [
			"-C",
			f.root,
			"worktree",
			"add",
			"-q",
			"--detach",
			wt,
		]);
		runOk(f, { dir: wt });
		expect(ids(f.launched())).toEqual(ROADMAP_IDS);
		expect(replay(f)).toContain("digest-version — 1 new finding(s)");
	});

	it("is silent on a standing or a shrinking set once delivered, and names only what was gained", () => {
		const f = fixture({ stubs: buildStubsWith(["k1", "k2"]) });
		runOk(f);
		expect(replay(f)).toContain("digest-version — 2 new finding(s)");

		runOk(f, { env: { WFC_NOW: nextDay } });
		expect(readStoredReport(f).report.text).toBe("");

		f.restub("digest-version", buildStubsWith(["k1"])["digest-version"]);
		fs.rmSync(path.join(f.common, STAMP));
		runOk(f, { env: { WFC_NOW: "2026-10-15T07:00:00Z" } });
		expect(readStoredReport(f).report.text).toBe("");
		replay(f);

		f.restub(
			"digest-version",
			buildStubsWith(["k1", "k2", "k3"])["digest-version"],
		);
		runOk(f, { env: { WFC_NOW: "2026-10-16T07:00:00Z" } });
		expect(readStoredReport(f).report.text).toContain(
			"digest-version — 1 new finding(s), 3 standing",
		);
	});

	it("names a BROKEN or MISSING check at every reading, delivered or not, and never a reporter or a SKIP", () => {
		const f = fixture({
			stubs: {
				"digest-version": {
					envelope: { ...buildOkEnvelope("x"), outcome: "BROKEN" },
				},
				"digest-render": { envelope: null, exit: 2 },
				"roadmap-ceilings": { exit: 2 },
			},
		});
		runOk(f);
		const first = readStoredReport(f).report.text;
		expect(first).toMatch(/^REPO-CHECKS \(2\)/);
		expect(first).toContain("  digest-version — ");
		expect(first).toContain("  digest-render — MISSING:");
		expect(first).not.toContain("roadmap-ceilings");
		expect(first).not.toContain("doc-map");
		expect(replay(f)).toContain("digest-render — MISSING:");

		runOk(f, { env: { WFC_NOW: nextDay } });
		expect(readStoredReport(f).report.text).toMatch(/^REPO-CHECKS \(2\)/);
		expect(replay(f)).toContain("digest-render — MISSING:");
	});

	it("says only what a check gained once it recovers from a BROKEN reading, never its whole backlog", () => {
		const f = fixture({ stubs: buildStubsWith(["k1", "k2"]) });
		runOk(f);
		replay(f);
		f.restub("digest-version", {
			envelope: { ...buildOkEnvelope("x"), outcome: "BROKEN" },
		});
		runOk(f, { env: { WFC_NOW: nextDay } });
		expect(replay(f)).toContain("digest-version — ");
		f.restub(
			"digest-version",
			buildStubsWith(["k1", "k2", "k3"])["digest-version"],
		);
		runOk(f, { env: { WFC_NOW: "2026-10-15T07:00:00Z" } });
		expect(readStoredReport(f).report.text).toContain(
			"digest-version — 1 new finding(s), 3 standing",
		);
	});

	it("keeps each repo's report and stamps under its own tracker, so one repo's delivery neither silences nor re-shows the other's", () => {
		const a = fixture({
			config: { ...ROADMAP_ONLY, tracker: "o/a" },
			stubs: buildStubsWith(["k1"]),
		});
		const b = fixture({
			config: { ...ROADMAP_ONLY, tracker: "o/b" },
			stubs: buildStubsWith(["k1"]),
		});
		const shared = {
			CLAUDE_CONFIG_DIR: a.config,
			WFC_CLAUDE_CONFIG_A: a.config,
			WFC_CLAUDE_CONFIG_B: a.config,
			WFC_CLAUDE_CONFIG_C: a.config,
		};
		runOk(a, { env: shared });
		expect(replay(a, shared)).toContain("o.a's daily checks");
		runOk(b, { env: shared });
		const { file, report } = readStoredReport(b, a.config);
		expect(path.basename(file)).toBe("repo-checks-o-b.report.json");
		expect(Object.keys(report.stamps)).toContain(
			"repo-checks.o.b.digest-version",
		);
		expect(report.text).toContain("digest-version — 1 new finding(s)");
		expect(replay(b, shared)).toContain("o.b's daily checks");

		runOk(a, { env: { ...shared, WFC_NOW: nextDay } });
		expect(readStoredReport(a, a.config).report.text).toBe("");
	});

	it("names no gained settled key, while a gained unsettled key on the same check still speaks", () => {
		const f = fixture({
			config: { contract: 1, founder: "F", tracker: "o/r", modules: [] },
			stubs: {
				criteria: buildFindings(
					"criteria",
					["NO-CRITERIA\t#2", "WAIVED\t#1"],
					"WARN",
				),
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
		runOk(f);
		expect(readStoredReport(f).report.text).toBe("");
		expect(Object.values(readStoredReport(f).report.stamps)).toContain(
			JSON.stringify(["NO-CRITERIA\t#2", "WAIVED\t#1"]),
		);

		f.restub(
			"criteria",
			buildFindings("criteria", [
				"NO-CRITERIA\t#2",
				"NO-CRITERIA\t#4",
				"UNVERIFIED\t#5",
				"WAIVED\t#1",
			]),
		);
		runOk(f, { env: { WFC_NOW: nextDay } });
		expect(readStoredReport(f).report.text.split("\n")[1]).toBe(
			"  criteria — 1 new finding(s), 1 standing",
		);
	});

	it("keeps a clobber the re-scan holds out of the report and in the standing issue", () => {
		const key = "CLOBBERED\t#8\t2026-10-01T06:00:00Z";
		const f = fixture({
			config: { contract: 1, founder: "F", tracker: "o/r", modules: [] },
			stubs: { clobbers: buildFindings("clobbers", [key]) },
		});
		runOk(f);
		expect(replay(f)).toContain("clobbers — 1 new finding(s)");
		f.restub("clobbers", {
			envelope: buildOkEnvelope("clobbers"),
			onRescan: buildFindings("clobbers", [key]).envelope,
		});
		const filed = f.issueBody.body();
		runOk(f, { env: { WFC_NOW: nextDay } });
		expect(job(f, "clobbers").keys).toEqual([key]);
		expect(readStoredReport(f).report.text).toBe("");
		expect(f.issueBody.body()).toBe(filed);
		expect(filed).toContain("- `clobbers` — FAIL, 1 finding(s).");
	});

	it("reads a stamp that will not parse as nothing delivered, and logs it", () => {
		const f = fixture({
			config: { ...ROADMAP_ONLY, tracker: "o/r" },
			stubs: buildStubsWith(["k1"]),
		});
		runOk(f);
		replay(f);
		const stamp = path.join(
			readStoredReport(f).dir,
			"repo-checks.o.r.digest-version.notified",
		);
		expect(fs.readFileSync(stamp, "utf8")).toBe('["k1"]');
		fs.writeFileSync(stamp, "{not json");
		runOk(f, { env: { WFC_NOW: nextDay } });
		expect(readStoredReport(f).report.text).toContain(
			"digest-version — 1 new finding(s), 1 standing",
		);
		expect(readGuardErrorsLog(f.config)).toContain(
			"delivery stamp repo-checks.o.r.digest-version will not parse",
		);
	});
});
