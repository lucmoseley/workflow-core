// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	builtThrough,
	newRepoSuite,
	SOURCE_AGENTS,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("warns where the source repo's AGENTS.md was edited before the move, and leaves it where it is", () => {
		const s = builtThrough("source repo", true);
		const agents = path.join(s.clone, "AGENTS.md");
		fs.writeFileSync(agents, `${SOURCE_AGENTS}Edited in the clone.\n`);
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(1);
		expect(r.stdout).toContain(
			"set aside      done — .husky/pre-commit → .husky/pre-commit.local, # shellcheck shell=sh added to .husky/pre-commit.local\n  warning: AGENTS.md differs from the source repo's and was left where it is\n",
		);
		expect(fs.readFileSync(agents, "utf8")).toBe(
			`${SOURCE_AGENTS}Edited in the clone.\n`,
		);
		expect(
			fs.existsSync(path.join(s.clone, "docs/source/AGENTS.source.md")),
		).toBe(false);
	}, 120_000);
});
