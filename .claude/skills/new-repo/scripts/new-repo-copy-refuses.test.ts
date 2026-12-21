// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	newRepoSuite,
	readScratchLeft,
	SOURCE_IGNORE,
	sandbox,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it("refuses, exit 2, a source repo whose .gitignore hides a parent directory of init's files, naming its line, and creates nothing", () => {
		const s = sandbox({ source: "node_modules/\n.claude/\n" });
		const r = s.run();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toMatch(
			/^preflight {6}STOPPED — the source repo's \.gitignore:2 \("\.claude\/"\) hides \.claude\/workflow-core\.json, .*, and no negation can undo it$/m,
		);
		expect(r.stdout).toContain(
			"Manual step: pick another source repo: the core's files cannot be kept trackable past that line\nThen start again: /new-repo\n",
		);
		expect(s.readState()).toBeNull();
		expect(readScratchLeft(s)).toEqual([]);
	});

	it("refuses, exit 2, a source repo with a hook the core's would overwrite, other than pre-commit, and creates nothing", () => {
		const s = sandbox({
			source: SOURCE_IGNORE,
			sourceFiles: { ".husky/pre-push": "npm test\n" },
		});
		const r = s.run();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			"preflight      STOPPED — the source repo has .husky/pre-push, which the core's hook of the same name would overwrite\n\nManual step: pick another source repo: only a source pre-commit can be kept, as .husky/pre-commit.local\nThen start again: /new-repo\n",
		);
		expect(s.readState()).toBeNull();
		expect(readScratchLeft(s)).toEqual([]);
	});

	it("refuses, exit 2, a source repo gh cannot reach, naming it and how to start again, and records no state", () => {
		const s = sandbox();
		const r = s.run("--source", "octo/nowhere");
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			"STOPPED — the source repo octo/nowhere is not reachable\n\nManual step: check its owner/name, and that gh's account can read it\nThen start again: /new-repo\n",
		);
		expect(s.readState()).toBeNull();
	});
});
