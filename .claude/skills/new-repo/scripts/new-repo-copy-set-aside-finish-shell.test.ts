// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	builtThrough,
	newRepoSuite,
	SET_ASIDE_HOOK,
	SOURCE_HOOK,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("finishes a move whose byte-for-byte copy was made but whose original was left, adding the shell directive the copy lacks (#1870)", () => {
		const s = builtThrough("source repo", true);
		fs.writeFileSync(
			path.join(s.clone, ".husky/pre-commit.local"),
			SOURCE_HOOK,
		);
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(1);
		expect(
			fs.readFileSync(path.join(s.clone, ".husky/pre-commit.local"), "utf8"),
		).toBe(SET_ASIDE_HOOK);
		expect(
			fs.readFileSync(path.join(s.clone, ".husky/pre-commit"), "utf8"),
		).not.toBe(SOURCE_HOOK);
	}, 120_000);
});
