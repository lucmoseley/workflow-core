// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	builtThrough,
	newRepoSuite,
	SOURCE_AGENTS,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("stops, exit 2, where the source repo's file and a different set-aside copy are both present, naming which to keep, and a re-run finishes the move once one is deleted", () => {
		const s = builtThrough("source repo", true);
		const copy = path.join(s.clone, "docs/source/AGENTS.source.md");
		fs.mkdirSync(path.dirname(copy), { recursive: true });
		fs.writeFileSync(copy, `${SOURCE_AGENTS}Kept: the tide notes.\n`);
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			"set aside      STOPPED — ~/tides holds both the source repo's AGENTS.md and a different docs/source/AGENTS.source.md\n\nManual step: keep the text you mean in ~/tides/docs/source/AGENTS.source.md, then delete ~/tides/AGENTS.md\n",
		);
		expect(fs.readFileSync(path.join(s.clone, "AGENTS.md"), "utf8")).toBe(
			SOURCE_AGENTS,
		);
		expect(fs.existsSync(path.join(s.clone, "CLAUDE.md"))).toBe(false);

		fs.rmSync(path.join(s.clone, "AGENTS.md"));
		const again = s.resume();
		expect(again.status, again.stdout).toBe(1);
		expect(again.stdout).toContain(
			"set aside      done — .husky/pre-commit → .husky/pre-commit.local, # shellcheck shell=sh added to .husky/pre-commit.local\n",
		);
		expect(statusOf(again.stdout, "first map")).toBe("STOPPED");
		expect(fs.readFileSync(copy, "utf8")).toBe(
			`${SOURCE_AGENTS}Kept: the tide notes.\n`,
		);
	}, 120_000);
});
