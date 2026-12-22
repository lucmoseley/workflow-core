// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	git,
	hookPath,
	hookScript,
	readCommitted,
	readHead,
	readIndex,
	run,
	runShowingHooks,
	sb,
	USAGE_LINE,
	write,
} from "./lib/commit-paths-testkit.ts";
import { buildLiveHook, SHOWN_LIVE } from "./lib/real-fd-run-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe("refusals — exit 2, nothing written to the index", () => {
	const refused = (args: string[], message: RegExp) => {
		const before = readIndex();
		const tip = readHead();
		const r = run(args);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(message);
		expect(r.stderr).toContain("Nothing written");
		expect(readIndex()).toBe(before);
		expect(readHead()).toBe(tip);
		return r;
	};

	it("refuses a call with no paths, saying why a bare commit is unsafe", () => {
		refused(
			["-m", "x", "--"],
			/no paths after `--`.*whatever the index holds/s,
		);
		refused(["-m", "x"], /no paths/);
	});

	it("refuses a path that exists nowhere, telling the session to check the spelling", () => {
		write("new.md");
		refused(
			["-m", "x", "--", "new.md", "typo.md"],
			/typo\.md exists nowhere.*Check the spelling/s,
		);
	});

	it("refuses a gitignored path, naming the matching rule", () => {
		write(".gitignore", "*.log\n");
		git("add", ".gitignore");
		git("commit", "-qm", "ignore logs");
		write("debug.log");
		refused(
			["-m", "x", "--", "debug.log"],
			/debug\.log is ignored \(\.gitignore:1:\*\.log\s+debug\.log\).*change the ignore rule first/s,
		);
	});

	it("refuses a directory holding untracked files, listing each one — git would leave them behind with exit 0 (mantahostels#1651)", () => {
		write("src/kept.md");
		git("add", "src/kept.md");
		git("commit", "-qm", "seed src");
		write("src/kept.md", "edited\n");
		write("src/new-a.md");
		write("src/deep/new-b.md");
		const r = refused(
			["-m", "x", "--", "src"],
			/src is a directory holding 2 file\(s\) git does not track/,
		);
		expect(r.stderr).toContain("  src/deep/new-b.md");
		expect(r.stderr).toContain("  src/new-a.md");
		expect(r.stderr).toContain("Name the ones that are yours");
	});

	it("refuses when every named path already matches HEAD, advising a check that the edit was saved", () => {
		refused(
			["-m", "x", "--", "a.md"],
			/nothing to commit.*Check the edit was saved/s,
		);
	});

	it("refuses a file untracked with `git rm --cached` and now ignored, edited or not (#2363)", () => {
		git("rm", "-q", "--cached", "a.md");
		write(".gitignore", "a.md\n");
		const rule =
			/a\.md is ignored \(\.gitignore:1:a\.md\s+a\.md\).*change the ignore rule first/s;
		refused(["-m", "x", "--", "a.md", ".gitignore"], rule);
		write("a.md", "edited\n");
		refused(["-m", "x", "--", "a.md"], rule);
	});

	it("refuses a directory untracked with `git rm -r --cached` and now ignored, naming the rule (#2363)", () => {
		write("d/x.log");
		git("add", "d");
		git("commit", "-qm", "seed d");
		git("rm", "-rq", "--cached", "d");
		write(".gitignore", "d/\n");
		refused(
			["-m", "x", "--", "d", ".gitignore"],
			/d is ignored \(\.gitignore:1:d\/\s+d\).*change the ignore rule first/s,
		);
	});

	it("refuses a directory a `!` rule re-includes as holding nothing tracked, not as ignored (#1663)", () => {
		write(".gitignore", "build*/\n!build-keep/\n");
		git("add", ".gitignore");
		git("commit", "-qm", "ignore builds but one");
		fs.mkdirSync(path.join(sb.repo, "build-keep"));
		const r = refused(
			["-m", "x", "--", "build-keep"],
			/build-keep is a directory holding nothing git tracks/,
		);
		expect(r.stderr).not.toMatch(/is ignored/);
	});

	it("refuses an empty directory, telling the session to name the files it means", () => {
		fs.mkdirSync(path.join(sb.repo, "empty"));
		refused(
			["-m", "x", "--", "empty"],
			/empty is a directory holding nothing git tracks.*Name the files/s,
		);
	});

	it("refuses --amend, -a and --no-verify as unknown options", () => {
		write("a.md", "edited\n");
		for (const flag of ["--amend", "-a", "--no-verify"])
			expect(
				refused(
					[flag, "-m", "x", "--", "a.md"],
					new RegExp(`unknown option ${flag}`),
				).stderr,
			).toContain(USAGE_LINE);
	});

	it("refuses an empty message and a message given twice", () => {
		write("a.md", "edited\n");
		expect(
			refused(["-m", "  ", "--", "a.md"], /no commit message/).stderr,
		).toContain(USAGE_LINE);
		expect(
			refused(["-m", "x", "-m", "y", "--", "a.md"], /give the message once/)
				.stderr,
		).toContain(USAGE_LINE);
	});
});

it("prints a hook's first fault while the hook still runs, and saves it in the report (#8308)", () => {
	const seen = path.join(sb.dir, "stderr.txt");
	hookScript("pre-commit", buildLiveHook(seen));
	write("a.md", "edited\n");
	const r = runShowingHooks(["-m", "x", "--", "a.md"], { stderrTo: seen });
	expect(r.status).toBe(3);
	const shown = fs.readFileSync(seen, "utf8");
	expect(shown).toContain(SHOWN_LIVE);
	const saved = /\.claude\/tmp\/commit-paths-refused-\S+\.txt/.exec(shown)?.[0];
	expect(fs.readFileSync(path.join(sb.repo, saved ?? ""), "utf8")).toContain(
		SHOWN_LIVE,
	);
});

describe("commits — exit 0, the hash and subject printed", () => {
	const lands = (args: string[], opts?: { stdin?: string }) => {
		const r = run(args, opts);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		const line = git("log", "-1", "--format=%h %s").trim();
		expect(r.stdout).toContain(`committed ${line}\n`);
		return r;
	};

	it("commits a file a `!` rule re-includes (#1663)", () => {
		write(".gitignore", "*.log\n!keep.log\n");
		git("add", ".gitignore");
		git("commit", "-qm", "ignore logs but one");
		write("keep.log");
		write("debug.log");
		const refusal = run(["-m", "x", "--", "debug.log"]);
		expect(refusal.status).toBe(2);
		expect(refusal.stderr).toMatch(
			/debug\.log is ignored \(\.gitignore:1:\*\.log\s+debug\.log\)/,
		);
		lands(["-m", "keep", "--", "keep.log"]);
		expect(readCommitted()).toBe("keep\nA\tkeep.log");
	});

	it("commits a single new file with no separate intent-add", () => {
		write("new.md");
		lands(["-m", "add new", "--", "new.md"]);
		expect(readCommitted()).toBe("add new\nA\tnew.md");
		expect(git("status", "--porcelain")).toBe("");
	});

	it("commits tracked and new paths together, and nothing else in the tree", () => {
		write("a.md", "edited\n");
		write("new.md");
		write("other.md");
		lands(["-m", "mixed", "--", "a.md", "new.md"]);
		expect(readCommitted()).toBe("mixed\nM\ta.md\nA\tnew.md");
		expect(git("status", "--porcelain")).toBe("?? other.md\n");
	});

	it("commits a new file inside an otherwise-tracked directory", () => {
		write("src/kept.md");
		git("add", "src/kept.md");
		git("commit", "-qm", "seed src");
		write("src/new.md");
		lands(["-m", "nested", "--", "src/new.md"]);
		expect(readCommitted()).toBe("nested\nA\tsrc/new.md");
	});

	it("commits a deleted tracked path", () => {
		fs.rmSync(path.join(sb.repo, "a.md"));
		lands(["-m", "drop a", "--", "a.md"]);
		expect(readCommitted()).toBe("drop a\nD\ta.md");
	});

	it("commits a `git mv` as a rename, its source gone from the index as well as the disk (#1794)", () => {
		git("mv", "a.md", "moved.md");
		lands(["-m", "move a", "--", "a.md", "moved.md"]);
		expect(readCommitted()).toBe("move a\nR100\ta.md\tmoved.md");
		expect(git("status", "--porcelain")).toBe("");
	});

	it("commits a `git mv` of a directory, each file under it as a rename (#1794)", () => {
		write("src/one.md");
		git("add", "src");
		git("commit", "-qm", "seed src");
		git("mv", "src", "lib");
		lands(["-m", "move src", "--", "src", "lib"]);
		expect(readCommitted()).toBe("move src\nR100\tsrc/one.md\tlib/one.md");
		expect(git("status", "--porcelain")).toBe("");
	});

	it("commits a directory whose only file went by `git mv` or `git rm`, named with an ignored file left in it (#2363)", () => {
		write(".gitignore", "*.log\n");
		write("src/one.md");
		write("src/s.log");
		write("old/two.md");
		write("old/s.log");
		git("add", ".gitignore", "src", "old");
		git("commit", "-qm", "seed src and old");
		git("mv", "src/one.md", "one.md");
		git("rm", "-q", "old/two.md");
		lands(["-m", "move one, drop two", "--", "src", "one.md", "old"]);
		expect(readCommitted()).toBe(
			"move one, drop two\nD\told/two.md\nR100\tsrc/one.md\tone.md",
		);
	});

	it("commits a new file on an unborn branch, where there is no HEAD to read, and still refuses a misspelt path", () => {
		git("checkout", "-q", "--orphan", "fresh");
		git("rm", "-rqf", "--cached", ".");
		write("new.md");
		const refusal = run(["-m", "x", "--", "new.md", "typo.md"]);
		expect(refusal.status).toBe(2);
		expect(refusal.stderr).toMatch(/typo\.md exists nowhere/);
		lands(["-m", "first", "--", "new.md"]);
		expect(readCommitted()).toBe("first\nA\tnew.md");
	});

	it("commits a directory holding only tracked files", () => {
		write("src/one.md");
		write("src/two.md");
		git("add", "src");
		git("commit", "-qm", "seed src");
		write("src/one.md", "edited\n");
		lands(["-m", "dir", "--", "src"]);
		expect(readCommitted()).toBe("dir\nM\tsrc/one.md");
	});

	it("takes a filename with a glob character literally", () => {
		write("n*.md");
		write("nope.md");
		lands(["-m", "star", "--", "n*.md"]);
		expect(readCommitted()).toBe("star\nA\tn*.md");
	});

	it("reads the message from a file and from stdin, backticks intact", () => {
		const msg = path.join(sb.dir, "msg.txt");
		fs.writeFileSync(msg, "from `file`\n\nbody line\n");
		write("one.md");
		lands(["-F", msg, "--", "one.md"]);
		expect(git("log", "-1", "--format=%B").trim()).toBe(
			"from `file`\n\nbody line",
		);
		write("two.md");
		lands(["-F", "-", "--", "two.md"], { stdin: "from `stdin`\n" });
		expect(git("log", "-1", "--format=%s").trim()).toBe("from `stdin`");
	});

	it("takes a message that is itself `--` as the message, not the separator", () => {
		write("new.md");
		lands(["-m", "--", "--", "new.md"]);
		expect(readCommitted()).toBe("--\nA\tnew.md");
	});

	it("runs the pre-commit hook on a passing commit", () => {
		const hook = hookPath("pre-commit");
		fs.writeFileSync(
			hook,
			`#!/bin/sh\ntouch ${shellQuote(path.join(sb.dir, "ran"))}\n`,
		);
		fs.chmodSync(hook, 0o755);
		write("new.md");
		lands(["-m", "x", "--", "new.md"]);
		expect(fs.existsSync(path.join(sb.dir, "ran"))).toBe(true);
	});

	it("works the same from a linked worktree", () => {
		const wt = path.join(sb.dir, "wt");
		git("worktree", "add", "-q", "-b", "side", wt);
		fs.writeFileSync(path.join(wt, "new.md"), "in the worktree\n");
		const r = run(["-m", "from wt", "--", "new.md"], { cwd: wt });
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/committed [0-9a-f]+ from wt\n/);
		expect(readCommitted("side")).toBe("from wt\nA\tnew.md");
		expect(readHead()).not.toBe(git("rev-parse", "side").trim());
	});
});
