// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { newRepoSuite, sandbox, statusOf } from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js after a part-way stop", () => {
	it("refuses, exit 2, where ~/<name> is its clone but the GitHub repo is gone", () => {
		const s = sandbox();
		fs.mkdirSync(path.join(s.clone, ".git"), { recursive: true });
		fs.writeFileSync(
			path.join(s.clone, ".git/new-repo.json"),
			JSON.stringify({ repo: "lucmoseley/tides" }),
		);
		const r = s.run();
		expect(r.status).toBe(2);
		expect(r.stdout).toMatch(
			/^preflight {6}STOPPED — ~\/tides holds this script's clone, but lucmoseley\/tides is gone from GitHub$/m,
		);
		expect(r.stdout).toContain(
			"Manual step: delete ~/tides too and start fresh\nThen start again: /new-repo",
		);
		expect(r.stdout).not.toContain("--resume");
		expect(s.readState()).toBeNull();
		expect(fs.existsSync(path.join(s.clone, ".git/new-repo.json"))).toBe(true);
	});

	it("stops at exit 1 when an issue create lands but reports failure, and --resume keeps the lowest map, closing every duplicate", () => {
		const s = sandbox({ hooks: false });
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.run();
		expect(r.status, r.stdout).toBe(1);
		expect(statusOf(r.stdout, "first map")).toBe("STOPPED");
		expect(r.stdout).toContain(
			"Re-run: node .claude/skills/new-repo/scripts/new-repo.js --resume tides --no-plugin-install\n",
		);
		expect(r.stdout).not.toContain("Manual step:");
		expect(s.readState().issues).toHaveLength(1);

		fs.rmSync(path.join(s.sb, "fail/issue-create"));
		const gh = s.readState();
		gh.issues.push(
			{ ...gh.issues[0], number: 2 },
			{ ...gh.issues[0], number: 3 },
		);
		fs.writeFileSync(
			path.join(s.sb, "github/lucmoseley/tides.json"),
			JSON.stringify(gh),
		);

		const again = s.resume();
		expect(again.status, again.stdout).toBe(0);
		expect(again.stdout).toMatch(/^first map {6}repaired — #1$/m);
		const [kept, ...dups] = s.readState().issues;
		expect(kept.state).toBe("OPEN");
		expect(kept.body).toContain("/wayfinder Chart the map on #1.");
		for (const dup of dups) {
			expect(dup.state).toBe("CLOSED");
			expect(dup.comments).toEqual([
				"duplicate of #1, filed by a failed new-repo run",
			]);
		}
		expect(s.git("rev-parse", "origin/main")).toBe(s.git("rev-parse", "HEAD"));
	}, 340_000);
});
