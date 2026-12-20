// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	cutMine,
	git,
	hookPath,
	readBytes,
	readCommitted,
	readHead,
	readIndex,
	readPrivates,
	run,
	sb,
	USAGE_LINE,
	write,
} from "./lib/commit-paths-testkit.ts";

describe("--patch: some of a file's lines, the working tree never written (#801)", () => {
	it("refuses a file both in the patch and named whole, and a patch that does not apply, writing neither index", () => {
		const patch = cutMine();
		const tip = readHead();
		const before = readIndex();
		let r = run(["-m", "x", "--patch", patch, "--", "a.md"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/a\.md is in the patch and also named whole.*Leave it to the patch/s,
		);
		const bare = path.join(sb.dir, "bare.patch");
		fs.writeFileSync(
			bare,
			"diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1 +0,0 @@\n-not in HEAD\n",
		);
		r = run(["-m", "x", "--patch", bare]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/the patch does not apply to HEAD.*Cut it from `git diff HEAD -U0/s,
		);
		expect(readHead()).toBe(tip);
		expect(readIndex()).toBe(before);
		expect(readPrivates()).toEqual([]);
	});

	it("refuses `.` from a subdirectory, a whole path holding a patched file, naming that file and leaving the index as it was", () => {
		write("src/b.md", "b\n");
		git("add", "src/b.md");
		git("commit", "-qm", "seed src");
		write("src/b.md", "mine\nb\n");
		const patch = path.join(sb.dir, "b.patch");
		fs.writeFileSync(patch, git("diff", "HEAD", "-U0", "--", "src/b.md"));
		const before = readIndex();
		const r = run(["-m", "x", "--patch", patch, "--", "."], {
			cwd: path.join(sb.repo, "src"),
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/src\/b\.md is in the patch and also named whole/);
		expect(readIndex()).toBe(before);
	});

	it("commits a rename, resetting both its sides in the index", () => {
		git("mv", "a.md", "moved.md");
		const patch = path.join(sb.dir, "mv.patch");
		fs.writeFileSync(patch, git("diff", "--cached", "-M", "HEAD"));
		git("reset", "-q");
		const r = run(["-m", "move", "--patch", patch]);
		expect(r.status).toBe(0);
		expect(readCommitted()).toBe("move\nR100\ta.md\tmoved.md");
		expect(git("diff", "--cached", "--name-only")).toBe("");
	});

	it("unstages a staged copy of a patched file, which stays in the working tree", () => {
		const patch = cutMine();
		write("a.md", "staged\n");
		git("add", "a.md");
		write("a.md", "mine\na\ntheirs\n");
		const r = run(["-m", "mine", "--patch", patch]);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toMatch(/staged/);
		expect(git("diff", "--cached", "--name-only")).toBe("");
		expect(readBytes("a.md").toString()).toBe("mine\na\ntheirs\n");
	});

	it("commits a new file intent-added to cut its diff, reading its empty index entry as no staged copy (#3959)", () => {
		write("new.md", "fresh\n");
		git("add", "-N", "--", "new.md");
		const patch = path.join(sb.dir, "new.patch");
		fs.writeFileSync(patch, git("diff", "--", "new.md"));
		const r = run(["-m", "add new", "--patch", patch]);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toMatch(/staged/);
		expect(readCommitted()).toBe("add new\nA\tnew.md");
		expect(git("show", "HEAD:new.md")).toBe("fresh\n");
		expect(git("status", "--porcelain", "--", "new.md")).toBe("");
	});

	it("exits 4 where the commit landed but the index stayed locked, giving the reset to run, saying never to re-run, and still running post-commit", () => {
		const hook = hookPath("commit-msg");
		fs.writeFileSync(hook, "#!/bin/sh\ntouch .git/index.lock\n");
		fs.chmodSync(hook, 0o755);
		const after = hookPath("post-commit");
		fs.writeFileSync(after, "#!/bin/sh\necho post-commit ran >&2\n");
		fs.chmodSync(after, 0o755);
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(4);
		expect(git("show", "HEAD:a.md")).toBe("mine\na\n");
		expect(r.stderr).toMatch(
			/Do not re-run this command: the commit has landed.*git reset -q -- ':\(top,literal\)a\.md'/s,
		);
		expect(r.stderr).toContain("post-commit ran");
		fs.rmSync(path.join(sb.repo, ".git", "index.lock"));
	});

	it("refuses --patch given twice, leaving the index as it was", () => {
		const patch = cutMine();
		const before = readIndex();
		const r = run(["-m", "x", "--patch", patch, "--patch", patch]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/give --patch once/);
		expect(r.stderr).toContain(USAGE_LINE);
		expect(readIndex()).toBe(before);
	});
});
