// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	cut,
	expectCommitted,
	expectNotInTree,
} from "./lib/commit-paths-patch-testkit.ts";
import { git, sb } from "./lib/commit-paths-testkit.ts";
import { committedRepoTemplate, defineTemplate } from "./lib/git-fixture.ts";

const committedSub = defineTemplate(committedRepoTemplate);

describe("--patch: some of a file's lines, the working tree never written (#801)", () => {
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
		expectCommitted(patch);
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
		expectCommitted(patch);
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
		expectCommitted(patch);
		expect(git("rev-parse", "HEAD:sub").trim()).toBe(next);
		subGit("commit", "-q", "--allow-empty", "-m", "three");
		const third = subGit("rev-parse", "HEAD");
		const bump = cut("bump.patch", "-U0", "--", "sub");
		fs.rmSync(sub, { recursive: true });
		fs.mkdirSync(sub);
		expectCommitted(bump);
		expect(git("rev-parse", "HEAD:sub").trim()).toBe(third);
	});
});
