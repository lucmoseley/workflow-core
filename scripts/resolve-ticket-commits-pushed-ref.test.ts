// @vitest-environment node
// #7986

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, gitRepo } from "./lib/arbiter-testkit.ts";
import { hexShaCommit } from "./lib/hex-sha-fixture.ts";
import {
	run,
	sb,
	setUp,
	untouched,
} from "./lib/resolve-ticket-commits-testkit.ts";
import { COMMENT } from "./lib/resolve-ticket-testkit.ts";

describe("commits the pushed ref lacks (#3101)", () => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" }).trim();
	const push = () => git("update-ref", "refs/remotes/origin/main", "HEAD");
	const fix = () => {
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			JSON.stringify({
				contract: 1,
				founder: "T",
				tracker: "acme/widgets",
				modules: [],
			}),
		);
		gitRepo(sb);
		commitAll(sb, "seed");
		push();
		fs.writeFileSync(path.join(sb.repo, "fix.txt"), "fixed\n");
		commitAll(sb, "Fix the stop (#534)");
	};

	it("refuses a close whose commit is not on the pushed ref, naming it and the escape", () => {
		setUp({ parentLabels: null });
		fix();
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("#534's commit is not on origin/main");
		expect(r.stderr).toContain(" Fix the stop (#534)\n");
		expect(r.stderr).toContain("**Unlanded:**");
		untouched();
	});

	it("passes once the commit is pushed", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		expect(run([]).status).toBe(0);
	});

	it("takes the pushed ref from the host root's config, not the worktree's (#4280)", () => {
		setUp({ parentLabels: null });
		fix();
		const wt = path.join(sb.repo, ".claude", "worktrees", "q");
		git("worktree", "add", "-q", "--detach", wt);
		fs.writeFileSync(
			path.join(wt, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, tracker: "acme/widgets", modules: [] }),
		);
		git("update-ref", "refs/remotes/origin/queue/q", "HEAD~1");
		const r = run([], COMMENT, wt);
		expect(r.stderr).toContain("#534's commit is not on origin/queue/q");
		untouched();
	});

	it("refuses a close whose comment names a commit off HEAD that origin/main lacks (#3092)", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(sb.repo, "side.txt"), "fixed\n");
		commitAll(sb, "Fix the stop");
		const sha = git("rev-parse", "HEAD");
		git("checkout", "-q", "-");
		const r = run(
			[],
			`${COMMENT}Fixed in ${sha}.\n**Door:** two-way — revert it.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`  ${git("rev-parse", "--short", sha)} Fix the stop\n`,
		);
		untouched();
	});

	it("refuses a close whose comment names such a commit by an all-digit short sha (#3230)", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		git("checkout", "-q", "-b", "side");
		const { sha, short } = hexShaCommit(sb.repo, "Fix the stop", "digits");
		git("checkout", "-q", "-");
		const r = run([], `${COMMENT}Fixed in ${short}.\n`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`  ${git("rev-parse", "--short", sha)} Fix the stop\n`,
		);
		untouched();
	});

	it("passes a comment whose Unlanded line says why", () => {
		setUp({ parentLabels: null });
		fix();
		expect(
			run([], `${COMMENT}**Unlanded:** a neighbour's cite in passing.\n`)
				.status,
		).toBe(0);
	});
});
