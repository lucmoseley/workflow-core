// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HOOKS } from "../../../../scripts/lib/adopter-skeleton.js";
import {
	builtThrough,
	IGNORE_BLOCK,
	KEEP_BLOCK,
	newRepoSuite,
	SOURCE_IGNORE,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("stops, exit 2, where a line in the clone's .gitignore defeats the negations, naming it, and a re-run only re-checks the block", () => {
		const s = builtThrough("init-adopter", true);
		const ignore = path.join(s.clone, ".gitignore");
		fs.appendFileSync(ignore, ".husky/\n");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(2);
		const line = `${SOURCE_IGNORE}/node_modules\n${IGNORE_BLOCK}`.split(
			"\n",
		).length;
		expect(r.stdout).toMatch(
			new RegExp(
				`^gitignore {6}STOPPED — \\.gitignore:${line} \\("\\.husky/"\\) hides \\.husky/prepare-commit-msg, .*, and no negation can undo it$`,
				"m",
			),
		);
		expect(r.stdout).toContain(
			"Manual step: narrow or remove that line in ~/tides — a pattern hiding a parent directory, such as `.claude/`, defeats any negation\n",
		);
		const written = fs.readFileSync(ignore, "utf8");
		expect(written).toBe(
			`${SOURCE_IGNORE}/node_modules\n${IGNORE_BLOCK}.husky/\n${KEEP_BLOCK.replace(
				"# --- end",
				`${[...HOOKS.filter((h) => h !== "pre-commit"), "pre-commit.local"]
					.map((h) => `!/.husky/${h}\n`)
					.join("")}# --- end`,
			)}`,
		);

		const again = s.resume();
		expect(again.status, again.stdout).toBe(2);
		expect(statusOf(again.stdout, "gitignore")).toBe("STOPPED");
		expect(fs.readFileSync(ignore, "utf8")).toBe(written);
	}, 120_000);
});
