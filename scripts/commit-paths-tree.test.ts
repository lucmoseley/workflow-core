// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	git,
	printTree,
	readLog,
	run,
	sb,
	USAGE_LINE,
	write,
} from "./lib/commit-paths-testkit.ts";

describe("--tree: the tree the commit would carry, nothing written (#1695)", () => {
	it("prints the tree a plain commit then carries — an edit, a new file and a deletion — whatever else the index holds", () => {
		write("gone.md");
		write("staged.md", "old\n");
		git("add", "gone.md", "staged.md");
		git("commit", "-qm", "seed");
		write("staged.md", "a staged copy\n");
		git("add", "staged.md");
		write("a.md", "a\nmine\n");
		write("new.md");
		fs.rmSync(path.join(sb.repo, "gone.md"));
		const printed = printTree(["--", "a.md", "new.md", "gone.md"]);
		expect(run(["-m", "x", "--", "a.md", "new.md", "gone.md"]).status).toBe(0);
		expect(git("rev-parse", "HEAD^{tree}").trim()).toBe(printed);
	});

	it("prints the tree a --patch commit then carries, a whole path included", () => {
		write("a.md", "mine\na\ntheirs\n");
		const diff = git("diff", "HEAD", "-U0", "--", "a.md");
		const patch = path.join(sb.dir, "mine.patch");
		fs.writeFileSync(patch, diff.slice(0, diff.lastIndexOf("@@ -1,0")));
		write("new.md");
		const printed = printTree(["--patch", patch, "--", "new.md"]);
		expect(run(["-m", "x", "--patch", patch, "--", "new.md"]).status).toBe(0);
		expect(git("rev-parse", "HEAD^{tree}").trim()).toBe(printed);
		expect(git("show", "HEAD:a.md")).toBe("mine\na\n");
	});

	it("prints HEAD's tree for paths that all match HEAD (#4288)", () => {
		expect(printTree(["--", "a.md"])).toBe(
			git("rev-parse", "HEAD^{tree}").trim(),
		);
	});

	it("prints HEAD's tree for a patch that leaves HEAD as it is (#4288)", () => {
		const blob = git("rev-parse", "HEAD:a.md").trim();
		const patch = path.join(sb.dir, "noop.patch");
		fs.writeFileSync(
			patch,
			`diff --git a/a.md b/a.md\nindex ${blob}..${blob} 100644\n--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n-a\n+a\n`,
		);
		expect(printTree(["--patch", patch])).toBe(
			git("rev-parse", "HEAD^{tree}").trim(),
		);
		const r = run(["-m", "x", "--patch", patch]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("leave HEAD as it is");
	});

	it.each([
		["a message", ["-m", "x", "--", "a.md"], "takes no message"],
		["no paths", [], "no paths after `--`"],
	])("refuses %s, logging no outcome", (_, args, why) => {
		const before = readLog();
		const r = run(["--tree", ...args]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(why);
		expect(r.stderr).toContain(USAGE_LINE);
		expect(r.stdout).toBe("");
		expect(readLog()).toBe(before);
	});
});
