import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { vi } from "vitest";
import { defineTemplate } from "./git-fixture.ts";

const AREA_FILES = [
	"scripts/lib/shell-parse.js",
	"scripts/guard-branch-publish.js",
	"scripts/hook-escape.js",
	".claude/skills/retro-sweep/SKILL.md",
	".agents/skills/tdd/SKILL.md",
];

const areaRepo = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q"], { cwd: dir });
	for (const f of AREA_FILES) {
		fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		fs.writeFileSync(path.join(dir, f), "");
	}
	execFileSync("git", ["add", "--", ...AREA_FILES], { cwd: dir });
});

export function trackAreaFiles(dir: string) {
	areaRepo.instantiate(dir);
	vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
}
