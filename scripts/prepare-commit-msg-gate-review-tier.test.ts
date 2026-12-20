// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	attempt,
	gitLog,
	LOG,
	type Probe,
	precommitStub,
	probe,
	programStub,
} from "./lib/prepare-commit-msg-gate-testkit.ts";
import { reviewTierStamp } from "./lib/review-tier-stamp.js";

describe("the review hold's Review-Tier: trailer (#3664)", () => {
	beforeEach(() => {
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", "session-under-test");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	const refusingTrailer = (p: Probe) => {
		const trailer = path.join(p.root, "scripts", "review-tier-trailer.js");
		fs.rmSync(trailer);
		fs.writeFileSync(
			trailer,
			programStub(1, "the hold refused the moved tree\n"),
		);
	};
	const stampFor = (p: Probe, name: string) =>
		fs.writeFileSync(
			reviewTierStamp(path.join(p.root, ".git"), name) as string,
			"t\nescalated\n",
		);
	const commitHeld = (p: Probe, message: string, flags: string[] = []) => {
		fs.writeFileSync(path.join(p.root, "f.txt"), "held\n");
		p.git("add", "--", "f.txt");
		const before = gitLog(p, "-1", "--format=%H");
		const r = attempt(p.root, "commit", "-qm", message, ...flags);
		return { ...r, moved: gitLog(p, "-1", "--format=%H") !== before };
	};

	it.each([
		["standing down on pre-commit's stamp", []],
		["running pre-commit itself under --no-verify", ["--no-verify"]],
	])(
		"refuses a commit %s where the trailer step refuses it (#3905)",
		(_, flags) => {
			const p = probe();
			p.precommitBody(precommitStub(path.join(p.root, LOG), 0));
			refusingTrailer(p);
			stampFor(p, "session-under-test");
			const r = commitHeld(p, "land it", flags);
			expect(r.code).toBe(1);
			expect(r.output).toContain("the hold refused the moved tree");
			expect(r.moved).toBe(false);
		},
	);

	it("starts no trailer on a commit with no stamp of this session's and no Review-Tier: line, which it would leave as it is (#5153)", () => {
		const p = probe();
		refusingTrailer(p);
		stampFor(p, "another-session");
		const r = commitHeld(p, "land it");
		expect(r.code).toBe(0);
		expect(r.output).not.toContain("the hold refused the moved tree");
		expect(r.moved).toBe(true);
	});

	it.each([["Review-Tier: escalated"], ["review-tier : escalated"]])(
		"starts the trailer on a message carrying %s, which it may strip (#5153)",
		(line) => {
			const p = probe();
			refusingTrailer(p);
			const r = commitHeld(p, `land it\n\n${line}`);
			expect(r.code).toBe(1);
			expect(r.output).toContain("the hold refused the moved tree");
		},
	);

	it("starts the trailer on this session's stamp, the id's other characters read as _ (#5153)", () => {
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", "a.b/c");
		const p = probe();
		refusingTrailer(p);
		stampFor(p, "a_b_c");
		const r = commitHeld(p, "land it");
		expect(r.code).toBe(1);
		expect(r.output).toContain("the hold refused the moved tree");
	});

	const dummyId = "x";
	const stampPrefix = path
		.basename(reviewTierStamp(".", dummyId) as string)
		.slice(0, -dummyId.length);
	const shellStamp = path.join(
		"$(git rev-parse --absolute-git-dir)",
		`${stampPrefix}$CLAUDE_CODE_SESSION_ID`,
	);
	const holding = (p: Probe) =>
		p.precommitBody(
			`t="$(git write-tree)"\nprintf '%s\\nescalated; areas=secrets; base=b; tree=%s; paths=f.txt\\n' "$t" "$t" >"${shellStamp}"\n${precommitStub(path.join(p.root, LOG), 0)}`,
		);
	const trailer = (p: Probe) =>
		gitLog(p, "-1", "--format=%(trailers:key=Review-Tier,valueonly)").trim();

	for (const [route, flags] of [
		["standing down on pre-commit's stamp", []],
		["running pre-commit itself under --no-verify", ["--no-verify"]],
	] as const)
		it(`writes it on a commit ${route}`, () => {
			const p = probe();
			holding(p);
			fs.writeFileSync(path.join(p.root, "f.txt"), "held\n");
			p.git("add", "--", "f.txt");
			const tree = execFileSync("git", ["write-tree"], {
				cwd: p.root,
				encoding: "utf8",
			}).trim();
			const r = attempt(p.root, "commit", "-qm", "land it", ...flags);
			expect(r.code).toBe(0);
			expect(trailer(p)).toBe(
				`escalated; areas=secrets; base=b; tree=${tree}; paths=f.txt`,
			);
		});
});
