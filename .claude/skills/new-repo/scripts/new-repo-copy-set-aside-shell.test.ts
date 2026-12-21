// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	builtThrough,
	newRepoSuite,
	SOURCE_HOOK,
	SOURCE_IGNORE,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("moves a source hook that names its shell byte for byte, adding nothing (#1870)", () => {
		const hook = `#!/bin/sh\n${SOURCE_HOOK}`;
		const s = builtThrough("source repo", true, {
			source: SOURCE_IGNORE,
			sourceFiles: { ".husky/pre-commit": hook },
		});
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(1);
		expect(r.stdout).toContain(
			"set aside      done — AGENTS.md → docs/source/AGENTS.source.md, .husky/pre-commit → .husky/pre-commit.local\n",
		);
		expect(
			fs.readFileSync(path.join(s.clone, ".husky/pre-commit.local"), "utf8"),
		).toBe(hook);
	}, 120_000);
});
