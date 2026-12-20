// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	cutMine,
	git,
	readBytes,
	readCommitted,
	readHead,
	readIndex,
	readPrivates,
	run,
	sb,
	write,
} from "./lib/commit-paths-testkit.ts";

describe("--patch: some of a file's lines, the working tree never written (#801)", () => {
	it("commits only the patch's hunk, leaves the other line in the working tree unwritten, and resets the index", () => {
		const patch = cutMine();
		const file = path.join(sb.repo, "a.md");
		const mtime = fs.statSync(file).mtimeMs;
		const r = run(["-m", "mine", "--patch", patch]);
		expect(r.status).toBe(0);
		expect(git("show", "HEAD:a.md")).toBe("mine\na\n");
		expect(readBytes("a.md").toString()).toBe("mine\na\ntheirs\n");
		expect(fs.statSync(file).mtimeMs).toBe(mtime);
		expect(git("diff", "--cached", "--name-only")).toBe("");
		expect(git("diff", "-U0", "--", "a.md")).toMatch(/^\+theirs$/m);
		expect(r.stdout).toMatch(/ a\.md \| 1 \+/);
		expect(readPrivates()).toEqual([]);
	});

	it("lands a pure insertion at its old-side line where an earlier hunk was cut (#1659)", () => {
		const lines = (n: number) =>
			Array.from({ length: n }, (_, i) => `l${i + 1}`);
		write("a.md", `${lines(10).join("\n")}\n`);
		write("b.md", "b1\n-- sig\nb3\nb4\n");
		git("add", "b.md");
		git("commit", "-qam", "seed");
		const tree = lines(10);
		tree.splice(8, 0, "mine2");
		tree.splice(5, 0, "theirs1", "theirs2");
		tree.splice(3, 0, "mine1");
		write("a.md", `${tree.join("\n")}\n`);
		write("b.md", "b1\nb3\nmineb\nb4\n");
		const diff = git("diff", "HEAD", "-U0", "--", "a.md", "b.md");
		const theirs = /^@@ -5,0 \+7,2 @@.*\n\+theirs1\n\+theirs2\n/m;
		expect(diff).toMatch(theirs);
		expect(diff).toMatch(/^@@ -8,0 \+12 @@/m);
		const patch = path.join(sb.dir, "mine.patch");
		fs.writeFileSync(patch, diff.replace(theirs, ""));
		const r = run(["-m", "mine", "--patch", patch]);
		expect(r.status).toBe(0);
		const want = lines(10);
		want.splice(8, 0, "mine2");
		want.splice(3, 0, "mine1");
		expect(git("show", "HEAD:a.md")).toBe(`${want.join("\n")}\n`);
		expect(git("show", "HEAD:b.md")).toBe("b1\nb3\nmineb\nb4\n");
	});

	it("adds whole paths after `--`, a new one included, in the same commit", () => {
		const patch = cutMine();
		write("new.md");
		write("other.md");
		const r = run(["-m", "both", "--patch", patch, "--", "new.md"]);
		expect(r.status).toBe(0);
		expect(readCommitted()).toBe("both\nM\ta.md\nA\tnew.md");
		expect(git("status", "--porcelain")).toBe(" M a.md\n?? other.md\n");
	});

	it("removes a whole path gone from disk that .gitignore now covers (#1960)", () => {
		const patch = cutMine();
		write("types/t.d.ts");
		git("add", "types/t.d.ts");
		git("commit", "-qm", "seed types");
		fs.rmSync(path.join(sb.repo, "types"), { recursive: true });
		write(".gitignore", "types/\n");
		const r = run([
			"-m",
			"untrack",
			"--patch",
			patch,
			"--",
			"types/t.d.ts",
			".gitignore",
		]);
		expect(r.status).toBe(0);
		expect(readCommitted()).toBe(
			"untrack\nA\t.gitignore\nM\ta.md\nD\ttypes/t.d.ts",
		);
	});

	it("keeps a tracked symlink whose target is gone, which is still on disk", () => {
		const patch = cutMine();
		fs.symlinkSync("target.md", path.join(sb.repo, "link.md"));
		git("add", "link.md");
		git("commit", "-qm", "seed link");
		fs.rmSync(path.join(sb.repo, "link.md"));
		fs.symlinkSync("elsewhere.md", path.join(sb.repo, "link.md"));
		const r = run(["-m", "repoint", "--patch", patch, "--", "link.md"]);
		expect(r.status).toBe(0);
		expect(readCommitted()).toBe("repoint\nM\ta.md\nM\tlink.md");
	});

	it("reads the patch's repo-root paths from a subdirectory", () => {
		write("src/b.md", "b\n");
		git("add", "src/b.md");
		git("commit", "-qm", "seed src");
		write("src/b.md", "b\nmine\n");
		fs.writeFileSync(
			path.join(sb.dir, "b.patch"),
			git("diff", "HEAD", "-U0", "--", "src/b.md"),
		);
		const r = run(["-m", "sub", "--patch", path.join(sb.dir, "b.patch")], {
			cwd: path.join(sb.repo, "src"),
		});
		expect(r.status).toBe(0);
		expect(readCommitted()).toBe("sub\nM\tsrc/b.md");
	});

	it("refuses a re-run once the patch has landed, naming the file and leaving HEAD and the index as they were, rather than adding its lines twice", () => {
		const patch = cutMine();
		expect(run(["-m", "mine", "--patch", patch]).status).toBe(0);
		const tip = readHead();
		const before = readIndex();
		const r = run(["-m", "mine", "--patch", patch]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/not cut against HEAD for a\.md.*already committed it, it is done/s,
		);
		expect(readHead()).toBe(tip);
		expect(readIndex()).toBe(before);
		expect(readPrivates()).toEqual([]);
	});
});
