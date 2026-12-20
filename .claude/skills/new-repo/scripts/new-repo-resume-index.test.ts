// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	newRepoSuite,
	readEndState,
	readWorld,
	statusOf,
	useWorlds,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js --resume after a part-way stop", () => {
	const held = useWorlds(false);

	it("compares end states built on different dates as equal, and any other change to the doc map as a difference (#8293)", () => {
		const s = held.world.at("push");
		const docMap = path.join(s.clone, "docs/doc-map.md");
		const readDateLine = (text: string) => /^v1\.0 · .+$/m.exec(text)?.[0];
		expect(readDateLine(fs.readFileSync(docMap, "utf8"))).not.toBe(
			readDateLine(held.golden.docMap),
		);
		expect(readEndState(s).tree).toBe(held.goldenEnd.tree);
		fs.appendFileSync(docMap, "\nOne more line.\n");
		expect(readEndState(s).tree).not.toBe(held.goldenEnd.tree);
	});

	it("foretells a commit and a push where the core has changed init's output since the skeleton commit, as the resume then makes them (#762)", () => {
		const s = held.world.at("push");
		const rules = path.join(s.clone, ".claude/workflow-core.md");
		fs.appendFileSync(rules, "\nA line an older core rendered.\n");
		s.git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-am", "older");
		s.git("-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "main");
		const before = readWorld(s);
		const dry = s.resume("--dry-run");
		expect(dry.status, dry.stdout).toBe(0);
		expect(readWorld(s)).toEqual(before);
		expect(fs.readdirSync(path.join(s.sb, "tmp"))).toEqual([]);
		expect(statusOf(dry.stdout, "commit")).toBe("would");
		expect(statusOf(dry.stdout, "push")).toBe("would");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(0);
		expect(statusOf(r.stdout, "commit")).toBe("done");
		expect(statusOf(r.stdout, "push")).toBe("done");
		expect(fs.readFileSync(rules, "utf8")).not.toContain("an older core");
	}, 340_000);

	it("finishes from the #725 trial's index: every skeleton path intent-added but the settings file a global gitignore hides", () => {
		const s = held.world.at("plugin reads");
		fs.mkdirSync(path.join(s.home, ".config/git"), { recursive: true });
		fs.writeFileSync(
			path.join(s.home, ".config/git/ignore"),
			"**/.claude/settings.local.json\n",
		);
		s.git(
			"add",
			"-N",
			"--",
			"CLAUDE.md",
			"AGENTS.md",
			".claude",
			"docs",
			".husky",
		);
		const r = s.resume();
		expect(r.status, r.stdout).toBe(0);
		expect(statusOf(r.stdout, "commit")).toBe("done");
		expect(s.git("ls-files", ".claude/settings.local.json")).toBe("");
		expect(s.git("status", "--porcelain", "--untracked-files=all")).toBe("");
	}, 340_000);
});
