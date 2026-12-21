// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	builtThrough,
	newRepoSuite,
	SET_ASIDE_HOOK,
	SOURCE_AGENTS,
	SOURCE_HOOK,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("finishes a move whose copy was made but whose original was left, and removes a CLAUDE.md that only links to AGENTS.md", () => {
		const s = builtThrough("source repo", true, {
			source: "node_modules/\n",
			sourceFiles: { "CLAUDE.md": { link: "AGENTS.md" } },
		});
		fs.mkdirSync(path.join(s.clone, ".husky"), { recursive: true });
		fs.writeFileSync(
			path.join(s.clone, ".husky/pre-commit.local"),
			SET_ASIDE_HOOK,
		);
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(1);
		expect(r.stdout).toContain(
			"set aside      done — CLAUDE.md, a link to AGENTS.md, removed, AGENTS.md → docs/source/AGENTS.source.md\n",
		);
		expect(fs.lstatSync(path.join(s.clone, "CLAUDE.md")).isSymbolicLink()).toBe(
			false,
		);
		expect(
			fs.readFileSync(
				path.join(s.clone, "docs/source/AGENTS.source.md"),
				"utf8",
			),
		).toBe(SOURCE_AGENTS);
		expect(
			fs.existsSync(path.join(s.clone, "docs/source/CLAUDE.source.md")),
		).toBe(false);
		expect(
			fs.readFileSync(path.join(s.clone, ".husky/pre-commit"), "utf8"),
		).not.toBe(SOURCE_HOOK);
		expect(
			fs.readFileSync(path.join(s.clone, ".husky/pre-commit.local"), "utf8"),
		).toBe(SET_ASIDE_HOOK);
	}, 120_000);
});
