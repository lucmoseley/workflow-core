// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { refusalReport } from "./refusal-report.js";

let dir: string;
beforeEach(() => {
	dir = mkScratchDir("refusal-report-");
	initGitRepo(dir, path.join(dir, "no-hooks"));
	vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
	vi.stubEnv("CLAUDE_CODE_SESSION_ID", "0123456789abcdef");
	vi.spyOn(process, "cwd").mockReturnValue(dir);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

it("saves everything kept, in order, in the session's own scratch file and names it", () => {
	const report = refusalReport("tool");
	expect(report.keep("first\n")).toBe("first\n");
	report.keep("second\n");
	const rel = ".claude/tmp/tool-refused-01234567.txt";
	expect(report.save()).toContain(rel);
	expect(fs.readFileSync(path.join(dir, rel), "utf8")).toBe("first\nsecond\n");
});

it("says why where the report cannot be saved", () => {
	fs.writeFileSync(path.join(dir, ".claude"), "a file, not a folder\n");
	expect(refusalReport("tool").save()).toMatch(/could not be saved \(.+\)/);
});
