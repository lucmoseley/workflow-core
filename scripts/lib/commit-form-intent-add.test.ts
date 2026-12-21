// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	git,
	run,
	shared,
	verdict,
	worktree,
	writes,
} from "./commit-form-testkit.ts";

describe("the warns a pathspec commit is owed (mantahostels#3280)", () => {
	const doc = "docs/a.md";

	const newFile = (rel: string, text = "new\n") => {
		fs.mkdirSync(path.dirname(path.join(shared, rel)), { recursive: true });
		fs.writeFileSync(path.join(shared, rel), text);
	};

	beforeEach(() => {
		writes();
		newFile(doc, "committed\n");
		git(shared, "add", "-A");
		git(shared, "commit", "-qm", "seed");
		fs.writeFileSync(path.join(shared, doc), "an unsaved edit\n");
	});

	describe("D1 — a word an earlier segment intent-adds", () => {
		it("suppresses mantahostels#1612, a false positive there", () => {
			newFile("new.md");
			const out = run(
				`git add -N new.md && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("suppresses in a linked worktree too, where mantahostels#1612 binds", () => {
			fs.writeFileSync(path.join(worktree, "new.md"), "new\n");
			expect(
				verdict('git add -N new.md && git commit -m "x" -- new.md', worktree),
			).toBe("allow");
		});

		it("still fires on -n, which stages nothing at all", () => {
			newFile("new.md");
			const out = run(
				`git add -n new.md && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).toContain("#1612");
		});

		it("still fires on a bundle carrying both — -nN is a dry run", () => {
			newFile("new.md");
			expect(
				run(`git add -nN new.md && git commit -m "x" -- ${doc} new.md`),
			).toContain("#1612");
		});

		it("suppresses through a bundled -N, e.g. `git add -vN`", () => {
			newFile("new.md");
			expect(
				run(`git add -vN new.md && git commit -m "x" -- ${doc} new.md`),
			).not.toContain("#1612");
		});

		it("suppresses only the word actually intent-added", () => {
			newFile("new.md");
			newFile("other.md");
			const out = run(
				`git add -N new.md && git commit -m "x" -- new.md other.md`,
			);
			expect(out).toContain("other.md");
			expect(out).not.toContain("new.md");
		});

		it("suppresses nothing when the add comes AFTER the commit", () => {
			newFile("new.md");
			expect(
				run(`git commit -m "x" -- ${doc} new.md && git add -N new.md`),
			).toContain("#1612");
		});

		it("suppresses across a `./` spelling difference (mantahostels#3315)", () => {
			newFile("new.md");
			const out = run(
				`git add -N ./new.md && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("suppresses across a doubled slash in the commit's own word (mantahostels#3315)", () => {
			newFile("new.md");
			const out = run(
				`git add -N new.md && git commit -m "x" -- ${doc} .//new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("resolves the word against the add segment's own cwd", () => {
			fs.mkdirSync(path.join(shared, "sub"), { recursive: true });
			newFile("sub/new.md");
			const out = run(
				`git -C ${path.join(shared, "sub")} add -N new.md && git commit -m "x" -- ${doc} sub/new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("suppresses a DIRECTORY word the intent-add lands inside (mantahostels#3318)", () => {
			newFile("src/new.md");
			const out = run(
				`git add -N src/new.md && git commit -m "x" -- ${doc} src`,
			);
			expect(out).not.toContain("#1612");
		});

		it("does not let an add under a prefix-sharing sibling suppress the word (mantahostels#3318)", () => {
			newFile("src/new.md");
			newFile("srcx/other.md");
			const out = run(`git add -N srcx/other.md && git commit -m "x" -- src`);
			expect(out).toContain("#1612");
		});

		it("suppresses a FILE word an intent-add of the directory covers (mantahostels#3321)", () => {
			newFile("src/new.md");
			const out = run(
				`git add -N src && git commit -m "x" -- ${doc} src/new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("does not let an add of a prefix-sharing sibling directory suppress the file (mantahostels#3321)", () => {
			newFile("src/new.md");
			newFile("srcx/other.md");
			expect(
				run(`git add -N srcx && git commit -m "x" -- src/new.md`),
			).toContain("#1612");
		});

		it("does not suppress an IGNORED file a plain add of the directory skips (mantahostels#3321)", () => {
			fs.writeFileSync(path.join(shared, ".gitignore"), "*.log\n");
			newFile("src/x.log");
			expect(run(`git add -N src && git commit -m "x" -- src/x.log`)).toContain(
				"#1612",
			);
		});

		it("suppresses that ignored file once the add carries -f (mantahostels#3321)", () => {
			fs.writeFileSync(path.join(shared, ".gitignore"), "*.log\n");
			newFile("src/x.log");
			const out = run(
				`git add -f -N src && git commit -m "x" -- ${doc} src/x.log`,
			);
			expect(out).not.toContain("#1612");
		});

		it("reads the long --force spelling too (mantahostels#3321)", () => {
			fs.writeFileSync(path.join(shared, ".gitignore"), "*.log\n");
			newFile("src/x.log");
			const out = run(
				`git add --force -N src && git commit -m "x" -- ${doc} src/x.log`,
			);
			expect(out).not.toContain("#1612");
		});

		it("reads -f out of a bundle too, e.g. `git add -fN` (mantahostels#3321)", () => {
			fs.writeFileSync(path.join(shared, ".gitignore"), "*.log\n");
			newFile("src/x.log");
			const out = run(
				`git add -fN src && git commit -m "x" -- ${doc} src/x.log`,
			);
			expect(out).not.toContain("#1612");
		});

		it("expands the directory argument against the add segment's own cwd (mantahostels#3321)", () => {
			fs.mkdirSync(path.join(shared, "sub"), { recursive: true });
			newFile("sub/src/new.md");
			const out = run(
				`git -C ${path.join(shared, "sub")} add -N src && git commit -m "x" -- ${doc} sub/src/new.md`,
			);
			expect(out).not.toContain("#1612");
		});
	});
});
