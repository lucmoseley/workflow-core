// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import {
	attempt,
	gitLog,
	HOLD,
	type Probe,
	probe,
	programStub,
	temps,
} from "./lib/prepare-commit-msg-gate-testkit.ts";

function loggingTo(p: Probe): string {
	for (const rel of ["scripts/lib/guard-log.sh", "scripts/lib/guard-root.sh"])
		fs.copyFileSync(path.join(ROOT, rel), path.join(p.root, rel));
	const config = mkScratchDir("prepare-commit-msg-config-");
	temps.push(config);
	vi.stubEnv("CLAUDE_CONFIG_DIR", config);
	return config;
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("the review hold on a cherry-pick's replay path (#3905)", () => {
	const refusing = (p: Probe) =>
		fs.writeFileSync(
			path.join(p.root, HOLD),
			programStub(1, "the hold refused this pick\n"),
		);
	const sideCommit = (p: Probe, rel: string) => {
		p.git("checkout", "-qb", "side");
		fs.writeFileSync(path.join(p.root, rel), "theirs\n");
		p.git("add", "--", rel);
		p.git("commit", "-qm", "theirs");
		const sha = gitLog(p, "-1", "--format=%H").trim();
		p.git("checkout", "-q", "-");
		return sha;
	};

	it("refuses a clean pick the hold refuses, naming the abort", () => {
		const p = probe();
		const pick = sideCommit(p, "f.txt");
		refusing(p);
		const r = attempt(p.root, "cherry-pick", pick);
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("the hold refused this pick");
		expect(r.output).toContain("git cherry-pick --abort");
		expect(fs.existsSync(path.join(p.gitDir(), "CHERRY_PICK_HEAD"))).toBe(true);
	});

	it("refuses --no-verify at a stopped pick, which reaches no pre-commit", () => {
		const p = probe();
		const pick = sideCommit(p, "f.txt");
		fs.writeFileSync(path.join(p.root, "f.txt"), "mine\n");
		p.git("add", "--", "f.txt");
		p.git("commit", "-qm", "mine");
		expect(attempt(p.root, "cherry-pick", pick).code).toBe(1);
		fs.writeFileSync(path.join(p.root, "f.txt"), "SNEAK\n");
		p.git("add", "--", "f.txt");
		refusing(p);
		const r = attempt(p.root, "commit", "-qm", "land", "--no-verify");
		expect(r.code).toBe(1);
		expect(r.output).toContain("the hold refused this pick");
	});

	it("passes where the hold is missing, saying so and logging it (#4051)", () => {
		const p = probe();
		const pick = sideCommit(p, "f.txt");
		fs.rmSync(path.join(p.root, HOLD));
		const config = loggingTo(p);
		const r = attempt(p.root, "cherry-pick", pick);
		expect(r.code).toBe(0);
		expect(r.output).toContain("this cherry-pick went unchecked");
		expect(readGuardErrorsLog(config)).toMatch(
			/\tprepare-commit-msg\treview-hold-gate\.js is missing — this cherry-pick went unchecked for a sensitive-path review\n$/,
		);
	});

	it("passes where the trailer script is missing, saying so and logging it (#4051)", () => {
		const p = probe();
		fs.rmSync(path.join(p.root, "scripts", "review-tier-trailer.js"));
		const config = loggingTo(p);
		fs.writeFileSync(path.join(p.root, "f.txt"), "new\n");
		p.git("add", "--", "f.txt");
		const r = attempt(p.root, "commit", "-qm", "land");
		expect(r.code).toBe(0);
		expect(r.output).toContain("lands with no Review-Tier: trailer");
		expect(readGuardErrorsLog(config)).toMatch(
			/\tprepare-commit-msg\treview-tier-trailer\.js is missing — this commit lands with no Review-Tier: trailer and no check that its tree stayed put\n$/,
		);
	});

	it("takes no hold on a rebase", () => {
		const p = probe();
		sideCommit(p, "f.txt");
		fs.writeFileSync(path.join(p.root, "g.txt"), "mine\n");
		p.git("add", "--", "g.txt");
		p.git("commit", "-qm", "mine");
		refusing(p);
		expect(attempt(p.root, "rebase", "side").code).toBe(0);
	});
});
