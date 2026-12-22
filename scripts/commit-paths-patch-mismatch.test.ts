// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	cut,
	expectCommitted,
	expectNotInTree,
} from "./lib/commit-paths-patch-testkit.ts";
import { cutMine, git, run, sb, write } from "./lib/commit-paths-testkit.ts";

describe("--patch: some of a file's lines, the working tree never written (#801)", () => {
	it("refuses a patch whose added lines this tree's files lack, as one cut in another worktree, naming each such file (#4338)", () => {
		write("b.md", "b\n");
		git("add", "b.md");
		git("commit", "-qm", "seed b");
		const patch = cutMine();
		write("b.md", "b\nmine b\n");
		fs.appendFileSync(patch, git("diff", "HEAD", "-U0", "--", "b.md"));
		git("checkout", "--", "a.md", "b.md");
		expectNotInTree(
			/lines, modes or contents are not in this tree's files for a\.md \(lacks the lines of hunk \+1\); b\.md \(lacks the lines of hunk \+2\)\./,
			["-m", "x", "--patch", patch],
			["--tree", "--patch", patch],
		);
	});

	it("commits a patch cut from a CRLF checkout, whose diff git prints in LF (#4338)", () => {
		git("config", "core.autocrlf", "true");
		const patch = cutMine();
		write("a.md", "mine\r\na\r\ntheirs\r\n");
		const r = run(["-m", "mine", "--patch", patch]);
		expect(r.status).toBe(0);
		expect(git("show", "HEAD:a.md")).toBe("mine\na\n");
	});

	it("refuses a patch deleting a file this tree still holds (#4338)", () => {
		write("b.md", "b\n");
		git("add", "b.md");
		git("commit", "-qm", "seed b");
		fs.rmSync(path.join(sb.repo, "b.md"));
		const patch = cut("rm.patch", "-U0", "--", "b.md");
		git("checkout", "--", "b.md");
		expectNotInTree(/for b\.md \(deleted, still on disk\)\./, [
			"-m",
			"rm",
			"--patch",
			patch,
		]);
	});

	it("refuses a mode change this tree's file does not have, and commits one it has (#4339)", () => {
		const file = path.join(sb.repo, "a.md");
		fs.chmodSync(file, 0o755);
		const patch = cut("mode.patch", "-U0", "--", "a.md");
		expect(fs.readFileSync(patch, "utf8")).toMatch(/^new mode 100755$/m);
		fs.chmodSync(file, 0o644);
		expectNotInTree(/for a\.md \(mode 100644, the patch gives 100755\)/, [
			"-m",
			"x",
			"--patch",
			patch,
		]);
		fs.chmodSync(file, 0o755);
		expectCommitted(patch);
		expect(git("ls-tree", "HEAD", "a.md")).toMatch(/^100755 /);
	});

	it("commits an executable-bit change where the checkout tracks no executable bit (#4339)", () => {
		const file = path.join(sb.repo, "a.md");
		fs.chmodSync(file, 0o755);
		const patch = cut("mode.patch", "-U0", "--", "a.md");
		fs.chmodSync(file, 0o644);
		git("config", "core.fileMode", "false");
		expectCommitted(patch);
		expect(git("ls-tree", "HEAD", "a.md")).toMatch(/^100755 /);
	});
});
