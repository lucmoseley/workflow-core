// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { builtThrough, newRepoSuite, SOURCE } from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("leaves a tag the source repo moved after the copy at origin's sha, and a re-run carries on past it", () => {
		const s = builtThrough("source repo", true);
		const v1 = s.git("rev-parse", "refs/tags/v1");
		execFileSync("git", [
			"-C",
			path.join(s.sb, "github", `${SOURCE}.git`),
			"tag",
			"-f",
			"v1",
			"trunk",
		]);
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(1);
		expect(r.stdout).toMatch(/^source repo {4}skipped — already done — /m);
		expect(
			execFileSync("git", ["ls-remote", "--tags", "--refs", "origin", "v1"], {
				cwd: s.clone,
				encoding: "utf8",
				env: s.env,
			}).split("\t")[0],
		).toBe(v1);
	}, 60_000);
});
