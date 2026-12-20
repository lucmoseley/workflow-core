// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	cutMine,
	git,
	readHead,
	readIndex,
	run,
	sb,
	write,
} from "./lib/commit-paths-testkit.ts";
import { committedRepoTemplate, defineTemplate } from "./lib/git-fixture.ts";

const committedSub = defineTemplate(committedRepoTemplate);

describe("--patch: some of a file's lines, the working tree never written (#801)", () => {
	const WayOut =
		/would show the commit reversed\. Cut the patch from `git diff HEAD -U0 -- <path>` \(`--binary` for a binary file\) in the tree you commit from\. Nothing written/;
	const expectNotInTree = (why: RegExp, ...runs: string[][]) => {
		const tip = readHead();
		const before = readIndex();
		for (const args of runs) {
			const r = run(args);
			expect(r.status).toBe(2);
			expect(r.stderr).toMatch(why);
			expect(r.stderr).toMatch(WayOut);
		}
		expect(readHead()).toBe(tip);
		expect(readIndex()).toBe(before);
	};
	const cut = (name: string, ...args: string[]) => {
		const patch = path.join(sb.dir, name);
		fs.writeFileSync(patch, git("diff", "HEAD", ...args));
		return patch;
	};
	const commits = (patch: string) =>
		expect(run(["-m", "x", "--patch", patch]).status).toBe(0);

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
		commits(patch);
		expect(git("ls-tree", "HEAD", "a.md")).toMatch(/^100755 /);
	});

	it("commits an executable-bit change where the checkout tracks no executable bit (#4339)", () => {
		const file = path.join(sb.repo, "a.md");
		fs.chmodSync(file, 0o755);
		const patch = cut("mode.patch", "-U0", "--", "a.md");
		fs.chmodSync(file, 0o644);
		git("config", "core.fileMode", "false");
		commits(patch);
		expect(git("ls-tree", "HEAD", "a.md")).toMatch(/^100755 /);
	});

	it("judges a file-to-symlink typechange by the link, not its delete (#4339)", () => {
		const file = path.join(sb.repo, "a.md");
		fs.rmSync(file);
		fs.symlinkSync("target", file);
		const patch = cut("link.patch", "-U0", "--", "a.md");
		expect(fs.readFileSync(patch, "utf8")).toMatch(/^new file mode 120000$/m);
		fs.rmSync(file);
		git("checkout", "--", "a.md");
		expectNotInTree(/for a\.md \(mode 100644, the patch gives 120000\)/, [
			"-m",
			"x",
			"--patch",
			patch,
		]);
		fs.rmSync(file);
		fs.symlinkSync("target", file);
		commits(patch);
		expect(git("ls-tree", "HEAD", "a.md")).toMatch(/^120000 /);
	});

	it("refuses a binary patch whose new blob this tree's file does not hold, and commits one it holds (#4339)", () => {
		const bin = path.join(sb.repo, "b.bin");
		fs.writeFileSync(bin, Buffer.from([0, 1, 2, 255]));
		git("add", "b.bin");
		git("commit", "-qm", "seed bin");
		fs.writeFileSync(bin, Buffer.from([0, 9, 9, 255]));
		const patch = cut("bin.patch", "--binary", "--", "b.bin");
		const post = git("hash-object", "b.bin").trim();
		git("checkout", "--", "b.bin");
		expectNotInTree(
			new RegExp(`for b\\.bin \\(blob [0-9a-f]+, the patch gives ${post}\\)`),
			["-m", "x", "--patch", patch],
		);
		fs.writeFileSync(bin, Buffer.from([0, 9, 9, 255]));
		commits(patch);
		expect(git("rev-parse", "HEAD:b.bin").trim()).toBe(post);
	});

	it("commits a submodule hunk matching the submodule's HEAD, refuses one that does not, and passes an uninitialised submodule (#4339)", () => {
		const sub = path.join(sb.repo, "sub");
		const subGit = (...args: string[]) =>
			execFileSync(
				"git",
				["-c", "user.name=t", "-c", "user.email=t@t", ...args],
				{ cwd: sub, encoding: "utf8" },
			).trim();
		committedSub.instantiate(sub);
		const old = subGit("rev-parse", "HEAD");
		git("add", "sub");
		git("commit", "-qm", "seed sub");
		subGit("commit", "-q", "--allow-empty", "-m", "two");
		const next = subGit("rev-parse", "HEAD");
		const patch = cut("sub.patch", "-U0", "--", "sub");
		subGit("checkout", "-q", old);
		expectNotInTree(/for sub \(lacks the lines of hunk \+1\)/, [
			"-m",
			"x",
			"--patch",
			patch,
		]);
		subGit("checkout", "-q", next);
		commits(patch);
		expect(git("rev-parse", "HEAD:sub").trim()).toBe(next);
		subGit("commit", "-q", "--allow-empty", "-m", "three");
		const third = subGit("rev-parse", "HEAD");
		const bump = cut("bump.patch", "-U0", "--", "sub");
		fs.rmSync(sub, { recursive: true });
		fs.mkdirSync(sub);
		commits(bump);
		expect(git("rev-parse", "HEAD:sub").trim()).toBe(third);
	});
});
