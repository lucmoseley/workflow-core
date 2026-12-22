// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	cutMine,
	git,
	hookPath,
	hookScript,
	readBytes,
	readCommitted,
	readHead,
	readIndex,
	readLastRun,
	readPrivates,
	run,
	runShowingHooks,
	sb,
	write,
} from "./lib/commit-paths-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe("--patch: some of a file's lines, the working tree never written (#801)", () => {
	it("runs the hooks against the private index, and a refusal touches neither the index nor the tree, leaves no private index and says a re-run is safe", () => {
		const hook = hookPath("pre-commit");
		fs.writeFileSync(
			hook,
			'#!/bin/sh\necho "index=$GIT_INDEX_FILE" >&2\nif [ -f gate-refuses ]; then echo "gate: fix the widget" >&2; exit 1; fi\n',
		);
		fs.chmodSync(hook, 0o755);
		const patch = cutMine();
		write("gate-refuses");
		const before = readIndex();
		const tip = readHead();
		const refused = runShowingHooks(["-m", "gated", "--patch", patch]);
		expect(refused.status).toBe(3);
		expect(refused.stderr).toMatch(/index=.*\.git\/commit-paths-\d+\.index/);
		expect(refused.stderr).toMatch(
			/re-running the same command after the fix is safe/,
		);
		expect(readHead()).toBe(tip);
		expect(readIndex()).toBe(before);
		expect(readBytes("a.md").toString()).toBe("mine\na\ntheirs\n");
		expect(readPrivates()).toEqual([]);

		fs.rmSync(path.join(sb.repo, "gate-refuses"));
		expect(run(["-m", "gated", "--patch", patch]).status).toBe(0);
		expect(git("show", "HEAD:a.md")).toBe("mine\na\n");
	});

	it("keeps its own message while another commit writes COMMIT_EDITMSG under its hooks (#2638)", () => {
		hookScript(
			"commit-msg",
			'echo "other message" > "$(git rev-parse --git-dir)/COMMIT_EDITMSG"',
		);
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(0);
		expect(readCommitted()).toBe("mine\nM\ta.md");
		expect(readPrivates()).toEqual([]);
	});

	it("hands prepare-commit-msg and commit-msg the message file as git does, committing what they leave in it", () => {
		hookScript("prepare-commit-msg", 'printf "\\nsource=%s\\n" "$2" >> "$1"');
		hookScript("commit-msg", 'printf "checked  \\n\\n\\n" >> "$1"');
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(0);
		expect(git("log", "-1", "--format=%B")).toBe(
			"mine\n\nsource=message\nchecked\n\n",
		);
		expect(git("reflog", "-1", "--format=%gs")).toBe("commit: mine\n");
	});

	it("refuses a message the hooks leave empty, nothing written", () => {
		hookScript("commit-msg", ': > "$1"');
		const tip = readHead();
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(
			/the prepare-commit-msg or commit-msg hook left the message empty.*Read what that hook printed above\. Nothing written\./,
		);
		expect(readHead()).toBe(tip);
	});

	it("refuses a pre-commit that leaves the index matching HEAD, nothing written", () => {
		hookScript("pre-commit", "git read-tree HEAD");
		const tip = readHead();
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(
			/pre-commit hook left the index matching HEAD, so there is nothing to commit\. Read what the hook printed above/,
		);
		expect(readHead()).toBe(tip);
	});

	it("strips comment lines where commit.cleanup is strip, as git commit -m does", () => {
		git("config", "commit.cleanup", "strip");
		hookScript("commit-msg", 'echo "# a comment" >> "$1"');
		expect(run(["-m", "mine", "--patch", cutMine()]).status).toBe(0);
		expect(git("log", "-1", "--format=%B")).toBe("mine\n\n");
	});

	it("signs where commit.gpgSign is set, refusing as git commit does when signing fails", () => {
		git("config", "commit.gpgSign", "true");
		git("config", "gpg.program", "false");
		const tip = readHead();
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(/git or a hook refused the commit/);
		expect(readHead()).toBe(tip);
	});

	it("refuses while a merge is in progress, nothing written", () => {
		fs.writeFileSync(
			path.join(sb.repo, ".git", "MERGE_HEAD"),
			`${readHead()}\n`,
		);
		const before = readIndex();
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/MERGE_HEAD is set: a merge, cherry-pick or revert is in progress.*Finish or abort it first\. Nothing written\./,
		);
		expect(readIndex()).toBe(before);
	});

	it("refuses, exit 3, where another commit moves HEAD while the hooks run, the ref update naming the HEAD the index was built on", () => {
		write("held.md");
		git("add", "held.md");
		git("commit", "-qm", "seed held");
		hookScript(
			"pre-commit",
			[
				`export GIT_INDEX_FILE=${shellQuote(path.join(sb.dir, "other.index"))}`,
				"git read-tree HEAD",
				'git update-index --add --cacheinfo "100644,$(echo edited | git hash-object -w --stdin),held.md"',
				'git update-ref HEAD "$(git commit-tree "$(git write-tree)" -p HEAD -m other)"',
			].join("\n"),
		);
		const r = run(["-m", "mine", "--patch", cutMine()]);
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(/cannot lock ref 'HEAD'/);
		expect(r.stderr).toContain("git or a hook refused the commit (exit");
		expect(r.stderr).toContain(
			"re-running the same command after the fix is safe",
		);
		expect(readCommitted()).toBe("other\nM\theld.md");
		expect(readPrivates()).toEqual([]);
		expect(readLastRun()?.outcome).toBe("git-refused");
	});
});
