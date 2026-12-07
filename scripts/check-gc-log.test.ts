// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "check-gc-log.mts");
const STATUS = path.join(__dirname, "status-report.js");
const WARNING =
	"warning: There are too many unreachable loose objects; run 'git prune' to remove them.";

let repo: string;
const emptyRepo = defineTemplate(emptyRepoTemplate);
beforeEach(() => {
	vi.stubEnv("GITHUB_ACTIONS", "");
	repo = emptyRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "gc-log-")),
	);
});
afterEach(() => {
	fs.rmSync(repo, { recursive: true, force: true });
});

const run = (args: string[] = []) => inProcess(SCRIPT, args, repo);

describe("standing gc.log (#6253)", () => {
	it("names a standing gc.log, its text and the gc command, and leaves it on disk", async () => {
		const at = path.join(repo, ".git", "gc.log");
		fs.writeFileSync(at, `${WARNING}\n`);
		const r = await run();
		expect(r.exit).toBe(0);
		expect(r.stderr).toContain("STANDING-GC-LOG");
		expect(r.stderr).toContain("too many unreachable loose objects");
		expect(r.stderr).toMatch(/git -C \S+ gc`/);
		expect(r.stderr).toContain(".husky/pre-auto-gc");
		expect(r.stderr).toContain("git config core.hooksPath");
		expect(fs.existsSync(at)).toBe(true);
	});

	it("names the gc command but not the hook for a log another failure wrote", async () => {
		fs.writeFileSync(
			path.join(repo, ".git", "gc.log"),
			"fatal: failed to run repack\n",
		);
		const r = await run();
		expect(r.stderr).toContain("STANDING-GC-LOG");
		expect(r.stderr).toMatch(/git -C \S+ gc`/);
		expect(r.stderr).not.toContain("pre-auto-gc");
	});

	it("is quiet when no gc.log stands", async () => {
		const r = await run(["--json"]);
		expect(r.exit).toBe(0);
		expect(JSON.parse(r.stdout).findings).toEqual([]);
	});

	it("skips outside a repository rather than calling it clean", async () => {
		fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
		const r = await run();
		expect(r.exit).toBe(0);
		expect(r.stderr).toMatch(/^SKIP: no git repository here/m);
	});

	it("reaches the founder through npm run status", async () => {
		fs.writeFileSync(path.join(repo, ".git", "gc.log"), `${WARNING}\n`);
		const r = await runInProcessAsync(STATUS, ["--only", "gc-log"], {
			cwd: repo,
			env: { ...process.env, CLAUDE_PROJECT_DIR: repo, GITHUB_ACTIONS: "" },
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("STANDING-GC-LOG");
	});
});
