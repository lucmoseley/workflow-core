// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-manual-freshness.js");
const MANUAL = "docs/operating-manual.md";
const ROADMAP = "docs/reference-roadmap.html";

let repo: string;
let sha: string;

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" });

const manual = (corrections: string, stampSha = sha, body = "") =>
	[
		"# Manual",
		"",
		`Reviewed against roadmap v1.0 (1 January 2026), roadmap commit ${stampSha} · reviewed against repo at ${stampSha}.`,
		"",
		corrections,
		"",
		"## 1. Mission — *Timeless*",
		"",
		body,
		"",
	].join("\n");

const write = (corrections: string, stampSha?: string) =>
	fs.writeFileSync(path.join(repo, MANUAL), manual(corrections, stampSha));

const writeBody = (body: string) =>
	fs.writeFileSync(
		path.join(repo, MANUAL),
		manual("**Corrections since last sync:** none.", sha, body),
	);

const checkUnder = (env: NodeJS.ProcessEnv | undefined, ...extra: string[]) => {
	const r = runInProcess(SCRIPT, [MANUAL, ROADMAP, ...extra], {
		cwd: repo,
		env,
	});
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
	};
};
const checkWith = (...extra: string[]) => checkUnder(undefined, ...extra);
const check = checkWith;

const rootAndRoadmap = defineTemplate((at) => {
	const gitAt = (...args: string[]) =>
		execFileSync("git", args, { cwd: at, encoding: "utf8" });
	gitAt("init", "-q", ".");
	gitAt("config", "user.email", "test@example.com");
	gitAt("config", "user.name", "test");
	fs.mkdirSync(path.join(at, "docs"));
	gitAt("commit", "-q", "--allow-empty", "-m", "root");
	fs.writeFileSync(
		path.join(at, ROADMAP),
		"<p>v1.0 · updated 1 Jan 2026</p>\n",
	);
	gitAt("add", ROADMAP);
	gitAt("commit", "-qm", "roadmap");
});

beforeEach(() => {
	repo = rootAndRoadmap.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "manual-fresh-test-")),
	);
	sha = git("rev-parse", "HEAD").trim();
});
afterEach(() => {
	fs.rmSync(repo, { recursive: true, force: true });
});

describe("check-manual-freshness — corrections log", () => {
	it("passes when nothing is outstanding", () => {
		write("**Corrections since last sync:** none.");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/corrections log:\s+none outstanding/);
	});

	it("passes a well-formed entry recorded at the current anchor", () => {
		write(
			[
				"**Corrections since last sync:**",
				`- 2026-08-02 · repo ${sha} · source founder ruling · §4 — weekly review slot recorded as 90 minutes.`,
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/corrections log:\s+1 entry line\(s\)/);
	});

	it("fails an entry that cites no source", () => {
		write(
			[
				"**Corrections since last sync:**",
				`- 2026-08-02 · repo ${sha} · §4 — weekly review slot recorded as 90 minutes.`,
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("cites no source");
	});

	it("fails when the stamp has advanced past a live entry", () => {
		fs.appendFileSync(path.join(repo, ROADMAP), "<p>later</p>\n");
		git("add", ROADMAP);
		git("commit", "-qm", "later roadmap");
		const newer = git("rev-parse", "HEAD").trim();
		write(
			[
				"**Corrections since last sync:**",
				`- 2026-08-02 · repo ${sha} · source #73 · §4 — OTA rate.`,
			].join("\n"),
			newer,
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("advanced the anchor without clearing the log");
	});

	it("fails an entry that is sourced but otherwise malformed", () => {
		write(
			[
				"**Corrections since last sync:**",
				"- sometime · source #73 — OTA rate.",
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("malformed");
	});

	it("accepts a blank line between the header and its entries", () => {
		write(
			[
				"**Corrections since last sync:**",
				"",
				`- 2026-08-02 · repo ${sha} · source #73 · §4 — OTA rate.`,
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/corrections log:\s+1 entry line\(s\)/);
	});

	it("reads the log under the stamp, not a later line quoting the label", () => {
		fs.writeFileSync(
			path.join(repo, MANUAL),
			[
				"# Manual",
				"",
				`Reviewed against roadmap v1.0 (1 January 2026), roadmap commit ${sha} · reviewed against repo at ${sha}.`,
				"",
				"**Corrections since last sync:** none.",
				"",
				"## 9. How this works",
				"",
				"**Corrections since last sync:** is where a targeted correction is logged.",
				"",
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/corrections log:\s+none outstanding/);
	});

	it("fails a manual with no corrections line at all", () => {
		fs.writeFileSync(
			path.join(repo, MANUAL),
			[
				"# Manual",
				"",
				`Reviewed against roadmap v1.0 (1 January 2026), roadmap commit ${sha} · reviewed against repo at ${sha}.`,
				"",
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no");
	});

	it('fails when the log reads "none." but entries follow it', () => {
		write(
			[
				"**Corrections since last sync:** none.",
				`- 2026-08-02 · repo ${sha} · source #73 — OTA rate.`,
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain('reads "none."');
	});

	it("fails when the log opens a list and carries no entries", () => {
		write("**Corrections since last sync:**");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("opens a list but carries no entries");
	});

	it("emits exactly one severity line, whatever the per-assertion state", () => {
		write(
			[
				"**Corrections since last sync:**",
				`- 2026-08-02 · repo ${sha} · §4 — OTA rate.`,
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(1);
		const severity = r.out.match(/^(OK|SKIP|WARN|FAIL|BROKEN):/gm) || [];
		expect(severity).toEqual(["FAIL:"]);
		expect(r.out).toMatch(/stamp shape:\s+valid/);
		expect(r.out).toContain("cites no source");
	});
});

describe("check-manual-freshness — --notify", () => {
	const notify = () => check("--notify");

	const roadmapAt = (version: string) => {
		fs.writeFileSync(
			path.join(repo, ROADMAP),
			`<p>${version} · updated 1 Jan 2026</p>\n`,
		);
	};

	it("says nothing at all when the manual is current", () => {
		write("**Corrections since last sync:** none.");
		const r = notify();
		expect(r.status).toBe(0);
		expect(r.out).toBe("");
	});

	it("reports a 5-9 MINOR drift", () => {
		roadmapAt("v1.6");
		write("**Corrections since last sync:** none.");
		const r = notify();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/6 roadmap MINOR versions behind/);
		expect(r.out).toMatch(/^WARN:/m);
	});

	it("prints the finding and drops the assertions that passed", () => {
		roadmapAt("v1.6");
		write("**Corrections since last sync:** none.");
		const r = notify();
		expect(r.out).toMatch(/roadmap distance:/);
		expect(r.out).not.toMatch(/stamp shape:/);
		expect(r.out).not.toMatch(/corrections log:/);
	});

	it("still reports a FAIL, which the daily run files as an issue as well", () => {
		roadmapAt("v1.12");
		write("**Corrections since last sync:** none.");
		const r = notify();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/^FAIL:/m);
		expect(r.out).toMatch(/12 roadmap MINOR versions behind/);
	});
});

describe("check-manual-freshness — cited paths", () => {
	const allowlistPath = () => path.join(repo, "allowlist.json");
	const allowlist = (entries: unknown[]) =>
		fs.writeFileSync(allowlistPath(), JSON.stringify({ allowlist: entries }));
	const checkAllowlisted = (...extra: string[]) =>
		checkWith("--allowlist", allowlistPath(), ...extra);

	it("reports a cited path that does not exist", () => {
		writeBody("Evidence: `docs/research/gone.md` (#1).");
		const r = checkAllowlisted();
		expect(r.out).toMatch(
			/cited paths:\s+1 miss\(es\): docs\/research\/gone\.md/,
		);
		expect(r.out).toMatch(/^WARN:/m);
		expect(r.status).toBe(0);
	});

	it("reads a cited .mts path as a path, reporting it missing (#8660)", () => {
		writeBody("See `scripts/gone.mts`.");
		expect(check().out).toMatch(
			/cited paths:\s+1 miss\(es\): scripts\/gone\.mts/,
		);
	});

	it("passes a cited path that exists", () => {
		writeBody("The roadmap lives at `docs/reference-roadmap.html`.");
		const r = checkAllowlisted();
		expect(r.out).toMatch(/cited paths:\s+1 cited path\(s\) resolve/);
		expect(r.out).toMatch(/^OK:/m);
	});

	it("adds nothing under --notify when every cited path resolves", () => {
		writeBody("The roadmap lives at `docs/reference-roadmap.html`.");
		expect(checkAllowlisted("--notify").out).toBe("");
	});

	it("ignores code spans that are not paths at all", () => {
		writeBody(
			"Cards `econ-revalidate` and `owner-uvp`, region `ap-southeast-1`, " +
				"`cookieless_mode: 'always'`, and `and/or` prose.",
		);
		const r = checkAllowlisted();
		expect(r.out).toMatch(/cited paths:\s+0 cited path\(s\) resolve/);
		expect(r.out).toMatch(/^OK:/m);
	});

	it("reads paths only from code spans, not from prose", () => {
		writeBody("Bare docs/research/gone.md in prose is not a citation.");
		expect(checkAllowlisted().out).toMatch(
			/cited paths:\s+0 cited path\(s\) resolve/,
		);
	});

	it("strips the sentence punctuation around a citation", () => {
		writeBody("See (`docs/reference-roadmap.html`), and stop.");
		expect(checkAllowlisted().out).toMatch(/1 cited path\(s\) resolve/);
	});

	it("suppresses an allowlisted token", () => {
		allowlist([{ token: "lib/nothing-yet/", reason: "not built yet" }]);
		writeBody("Planned home: `lib/nothing-yet/`.");
		const r = checkAllowlisted();
		expect(r.out).not.toMatch(/miss\(es\)/);
		expect(r.out).toMatch(/^OK:/m);
	});

	it("checks the path an allowlisted token stands for, so a rename still shows", () => {
		allowlist([
			{ token: "roadmap.html", path: "docs/roadmap.html", reason: "basename" },
		]);
		writeBody("The roadmap (`roadmap.html`) is authoritative.");
		const r = checkAllowlisted();
		expect(r.out).toMatch(/roadmap\.html \(stands for docs\/roadmap\.html\)/);
		expect(r.out).toMatch(/^WARN:/m);
		expect(r.status).toBe(0);
	});

	it("warns about an allowlist entry the manual no longer cites", () => {
		allowlist([{ token: "lib/gone/", reason: "removed from the manual" }]);
		writeBody("Nothing cited here.");
		const r = checkAllowlisted();
		expect(r.out).toMatch(
			/allowlists "lib\/gone\/", which the manual no longer cites/,
		);
		expect(r.status).toBe(0);
	});

	it("caps the list so a mass rename cannot flood a session start", () => {
		writeBody(
			[1, 2, 3, 4, 5, 6, 7].map((n) => `\`docs/gone-${n}.md\``).join(" and "),
		);
		const r = checkAllowlisted();
		expect(r.out).toMatch(/7 miss\(es\)/);
		expect(r.out).toMatch(/\(\+2 more\)/);
		expect(r.out).not.toMatch(/gone-6\.md/);
	});

	it("is BROKEN on an allowlist it cannot parse", () => {
		fs.writeFileSync(allowlistPath(), "{ not json");
		writeBody("");
		const r = checkAllowlisted();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/cannot parse/);
	});

	it("is BROKEN on an allowlist entry missing its reason, naming the two fields an entry needs", () => {
		allowlist([{ token: "lib/x/" }]);
		writeBody("");
		const r = checkAllowlisted();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/needs a string "token" and "reason"/);
	});
});

describe("check-manual-freshness — a git that will not answer (#3068)", () => {
	it("is BROKEN, never a stamp that fails to resolve", () => {
		write("**Corrections since last sync:** none.");
		const exitsOne = path.join(repo, "git");
		fs.writeFileSync(exitsOne, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		const r = checkUnder({ ...process.env, WFC_GIT: exitsOne });
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/would not resolve/);
		expect(r.out).not.toMatch(/does not resolve/);
	});
});
