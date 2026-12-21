// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	git,
	logged,
	run,
	shared,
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
		const listFile = (
			rel: string,
			lines: string[],
			sep = "\n",
			terminated = true,
		) => {
			newFile(rel, lines.join(sep) + (terminated ? sep : ""));
			return rel;
		};

		it("reads the last line of a list with no terminator after it (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"], "\n", false);
			const out = run(
				`git add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("reads the last element of an unterminated NUL list too (mantahostels#3324)", () => {
			newFile("new.md");
			newFile("other.md");
			listFile("paths.bin", ["other.md", "new.md"], "\0", false);
			const out = run(
				`git add -N --pathspec-from-file paths.bin --pathspec-file-nul && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("records a DIRECTORY named as the list, rather than reading it per line (mantahostels#3324)", () => {
			newFile("new.md");
			fs.mkdirSync(path.join(shared, "listdir"), { recursive: true });
			expect(
				run(
					`git add -N --pathspec-from-file listdir && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
			expect(logged()).toMatch(/could not read the pathspec list/);
		});

		it("suppresses through a --pathspec-from-file list (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			const out = run(
				`git add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("reads the --pathspec-from-file=<file> spelling too (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			const out = run(
				`git add -N --pathspec-from-file=paths.txt && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("suppresses every line of the list, not just the first (mantahostels#3324)", () => {
			newFile("new.md");
			newFile("other.md");
			listFile("paths.txt", ["new.md", "other.md"]);
			const out = run(
				`git add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} new.md other.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("expands a DIRECTORY line of the list, as a bare word is expanded (mantahostels#3324)", () => {
			newFile("src/new.md");
			listFile("paths.txt", ["src"]);
			const out = run(
				`git add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} src/new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("resolves the list file against the add segment's own cwd (mantahostels#3324)", () => {
			fs.mkdirSync(path.join(shared, "sub"), { recursive: true });
			newFile("sub/new.md");
			listFile("sub/paths.txt", ["new.md"]);
			const out = run(
				`git -C ${path.join(shared, "sub")} add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} sub/new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("reads a NUL-separated list under --pathspec-file-nul (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.bin", ["new.md"], "\0");
			const out = run(
				`git add -N --pathspec-from-file paths.bin --pathspec-file-nul && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("takes a NUL list literally — no CR is stripped off it (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.bin", ["new.md\r"], "\0");
			expect(
				run(
					`git add -N --pathspec-from-file paths.bin --pathspec-file-nul && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("strips the CR off a CRLF-separated list, as git does (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"], "\r\n");
			const out = run(
				`git add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("suppresses nothing when the list comes from stdin, and records it (mantahostels#3324)", () => {
			newFile("new.md");
			expect(
				run(`git add -N --pathspec-from-file - && git commit -m "x" -- new.md`),
			).toContain("#1612");
			expect(logged()).toMatch(/takes its paths from stdin/);
		});

		it("records a list file it could not read, rather than reading none (mantahostels#3324)", () => {
			newFile("new.md");
			expect(
				run(
					`git add -N --pathspec-from-file absent.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
			expect(logged()).toMatch(/could not read the pathspec list/);
		});

		it("suppresses nothing on a C-quoted line, which it does not decode (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.txt", ['"new.md"']);
			expect(
				run(
					`git add -N --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("records nothing off the list under -n, which stages nothing (mantahostels#3324)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			expect(
				run(
					`git add -nN --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("does not record an IGNORED file under a directory line without -f (mantahostels#3324)", () => {
			fs.writeFileSync(path.join(shared, ".gitignore"), "*.log\n");
			newFile("src/x.log");
			listFile("paths.txt", ["src"]);
			expect(
				run(
					`git add -N --pathspec-from-file paths.txt && git commit -m "x" -- src/x.log`,
				),
			).toContain("#1612");
		});

		it("records nothing off a list an earlier segment redirects into (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			expect(
				run(
					`printf 'other.md\\n' > paths.txt && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
			expect(logged()).toMatch(
				/is rewritten by a redirect in the same command/,
			);
		});

		it("still suppresses where the redirect names some other file (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			const out = run(
				`printf 'x\\n' > log.txt && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("still suppresses through a list the command APPENDS to (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			const out = run(
				`printf 'other.md\\n' >> paths.txt && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- ${doc} new.md`,
			);
			expect(out).not.toContain("#1612");
		});

		it("treats a redirect target it cannot read as the list itself (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			expect(
				run(
					`printf 'x\\n' > $LIST && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("reads the >| spelling as a clobber into the list (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			expect(
				run(
					`printf 'other.md\\n' >| paths.txt && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("reads a redirect written with no space before its target (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			expect(
				run(
					`echo other.md>paths.txt && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("reads an ABSOLUTE redirect target, which no basename arm catches (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			expect(
				run(
					`printf 'other.md\\n' > ${path.join(shared, "paths.txt")} && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("reads a descriptor-prefixed redirect into the list (mantahostels#3327)", () => {
			newFile("new.md");
			listFile("paths.txt", ["new.md"]);
			expect(
				run(
					`printf 'x\\n' 2> paths.txt && git add -N --pathspec-from-file paths.txt && git commit -m "x" -- new.md`,
				),
			).toContain("#1612");
		});

		it("matches a redirect target by name where it resolves elsewhere (mantahostels#3327)", () => {
			fs.mkdirSync(path.join(shared, "sub"), { recursive: true });
			newFile("sub/new.md");
			listFile("sub/paths.txt", ["new.md"]);
			expect(
				run(
					`printf 'x\\n' > ../paths.txt && git -C ${path.join(shared, "sub")} add -N --pathspec-from-file paths.txt && git commit -m "x" -- sub/new.md`,
				),
			).toContain("#1612");
		});
	});

	describe("D2 — mantahostels#1651's verdict is deferred to the emission foot", () => {
		const mixedDir = () => {
			fs.mkdirSync(path.join(shared, "src"), { recursive: true });
			fs.writeFileSync(path.join(shared, "src", "old.md"), "old\n");
			git(shared, "add", "src/old.md");
			git(shared, "commit", "-qm", "src");
			fs.writeFileSync(path.join(shared, "src", "old.md"), "edited\n");
			newFile("src/new.md");
		};

		it("loses to mantahostels#1612 in a later segment", () => {
			mixedDir();
			newFile("loose.md");
			const out = run(
				'git commit -m "x" -- src && git commit -m "y" -- loose.md',
			);
			expect(out).toContain("#1612");
			expect(out).not.toContain("#1651");
		});

		it("still fires where nothing later claims the slot", () => {
			mixedDir();
			expect(run('git commit -m "x" -- src')).toContain("#1651");
		});

		it("still binds in a linked worktree, where the walk returns early", () => {
			fs.mkdirSync(path.join(worktree, "src"), { recursive: true });
			fs.writeFileSync(path.join(worktree, "src", "old.md"), "old\n");
			git(worktree, "add", "src/old.md");
			git(worktree, "commit", "-qm", "src");
			fs.writeFileSync(path.join(worktree, "src", "old.md"), "edited\n");
			fs.writeFileSync(path.join(worktree, "src", "new.md"), "new\n");
			expect(run('git commit -m "x" -- src', worktree)).toContain("#1651");
		});

		it("still loses to mantahostels#1612, which is decided before it", () => {
			mixedDir();
			newFile("loose.md");
			const out = run('git commit -m "x" -- src loose.md');
			expect(out).toContain("#1612");
			expect(out).not.toContain("#1651");
		});
	});
});
