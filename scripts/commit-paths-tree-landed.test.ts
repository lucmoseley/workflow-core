// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { git, printTree, run, sb, write } from "./lib/commit-paths-testkit.ts";

describe("--tree: the tree the commit would carry, nothing written (#1695)", () => {
	it("prints HEAD's tree for a patch already committed — an edit and a deletion, a whole path beside it — where the commit refuses (#4700)", () => {
		write("gone.md");
		git("add", "gone.md");
		git("commit", "-qm", "seed");
		write("a.md", "mine\na\n");
		fs.rmSync(path.join(sb.repo, "gone.md"));
		write("whole.md");
		const patch = path.join(sb.dir, "mine.patch");
		fs.writeFileSync(
			patch,
			git("diff", "HEAD", "-U0", "--", "a.md", "gone.md"),
		);
		expect(run(["-m", "x", "--patch", patch, "--", "whole.md"]).status).toBe(0);
		expect(printTree(["--patch", patch, "--", "whole.md"])).toBe(
			git("rev-parse", "HEAD^{tree}").trim(),
		);
		const r = run(["-m", "x", "--patch", patch]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("was not cut against HEAD for a.md");
	});

	it.each([
		[
			"a new file",
			() => {
				write("new.md");
				git("add", "-N", "new.md");
				return git("diff", "HEAD", "-U0", "--", "new.md");
			},
		],
		[
			"a rename with an edit",
			() => {
				git("mv", "a.md", "moved.md");
				write("moved.md", "a\nmine\n");
				git("add", "moved.md");
				return git("diff", "--cached", "-M", "HEAD", "--", "a.md", "moved.md");
			},
		],
		[
			"a pure rename",
			() => {
				git("mv", "a.md", "moved.md");
				return git("diff", "--cached", "-M", "HEAD", "--", "a.md", "moved.md");
			},
		],
	])(
		"prints HEAD's tree for %s already committed, which no preimage marks stale (#4700)",
		(_, cut) => {
			fs.writeFileSync(path.join(sb.dir, "mine.patch"), cut());
			git("add", "-A");
			git("commit", "-qm", "x");
			expect(printTree(["--patch", path.join(sb.dir, "mine.patch")])).toBe(
				git("rev-parse", "HEAD^{tree}").trim(),
			);
		},
	);

	it.each([
		[
			"cut against neither HEAD nor its commit",
			() => {
				write("a.md", "other\n");
				git("commit", "-qam", "other");
			},
		],
		[
			"committed for only some of its files",
			() => git("commit", "-qm", "part", "--", "a.md"),
		],
	])("refuses a patch %s, naming the file and the re-cut", (_, land) => {
		write("b.md");
		git("add", "b.md");
		git("commit", "-qm", "seed");
		write("a.md", "mine\na\n");
		write("b.md", "mine\nb.md\n");
		const patch = path.join(sb.dir, "mine.patch");
		fs.writeFileSync(patch, git("diff", "HEAD", "-U0", "--", "a.md", "b.md"));
		land();
		write("a.md", "mine\na\n");
		const r = run(["--tree", "--patch", patch]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("was not cut against HEAD for a.md");
		expect(r.stderr).toContain("git diff HEAD -U0 -- <path>");
	});
});
