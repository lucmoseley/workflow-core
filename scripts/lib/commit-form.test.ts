// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	CLOSES,
	dir,
	elsewhere,
	git,
	handed,
	handedText,
	judge,
	logged,
	NO_VERIFY,
	pushHead,
	readDenyReason,
	run,
	said,
	scratch,
	shared,
	verdict,
	verdictOf,
	worktree,
	writes,
} from "./commit-form-testkit.ts";
import { mkDirOutsideRepo } from "./git-fixture.ts";
import type { Decision } from "./guard-entry.js";
import { GATES } from "./precommit-gates.js";

const handedProse = (d: Decision | null) => handedText(d).replace(/\s+/g, " ");

const AMEND = "This amend rewrites a commit already pushed";

describe("--no-verify is denied — it silently disables the secrets scan", () => {
	it("takes its no-override line from the rule store (#4129)", () => {
		const rules = fs.mkdtempSync(path.join(os.tmpdir(), "commit-form-rules-"));
		fs.writeFileSync(path.join(rules, "self-spelt-escape.txt"), "ESCAPE.\n");
		try {
			expect(
				run('git commit --no-verify -m "msg" -- a.md', shared, "test", {
					WFC_RULES_DIR: rules,
				}),
			).toContain("There is no override, deliberately — ESCAPE. The git-hook");
		} finally {
			fs.rmSync(rules, { recursive: true, force: true });
		}
	});

	it.each([
		['git commit --no-verify -m "msg" -- a.md', "the full spelling"],
		[
			'git commit -n -m "msg" -- a.md',
			"the short form git reads as --no-verify",
		],
		['git commit --no-verif -m "msg" -- a.md', "an unambiguous abbreviation"],
		['git commit --no-veri -m "msg" -- a.md', "the shortest unambiguous one"],
		['git commit -nm "msg" -- a.md', "bundled ahead of the message flag"],
		['git commit -vn -m "msg" -- a.md', "bundled behind another short flag"],
		['npm run check && git commit -n -m "msg" -- a.md', "later in a chain"],
		['git commit --no-verify --amend -m "msg" -- a.md', "amending"],
		['{ git commit --no-verify -m "msg" -- a.md; }', "in a brace group"],
		['! git commit --no-verify -m "msg" -- a.md', "negated"],
		['if true; then git commit --no-verify -m "msg" -- a.md; fi', "in an if"],
		[
			'for f in a.md; do git commit --no-verify -m "msg" -- $f; done',
			"in a for loop",
		],
		[
			'while true; do git commit --no-verify -m "msg" -- a.md; done',
			"in a while loop",
		],
	])("%s — %s", (command) => {
		expect(verdict(command)).toBe("deny");
	});

	it("says what the flag skips, and offers no override", () => {
		const msg = readDenyReason('git commit --no-verify -m "msg" -- a.md');
		expect(msg).toContain("secrets scan");
		expect(msg).toContain("are the founder's to set, never yours");
		expect(msg).not.toContain("WFC_ALLOW_BRANCH=1");
	});

	it("does not leak the quote-masking sentinel into the message", () => {
		expect(run('git commit -n -m "Re-derive the figures"')).not.toContain(
			"QSTR",
		);
	});

	it.each([
		["git add -n .", "add's -n is --dry-run"],
		["git add -vN new.md", "and -N there is intent-to-add"],
	])("%s — %s, so it is allowed", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it.each([
		[
			'git commit --no-ver -m "msg" -- a.md',
			"ambiguous with --no-verbose, so git rejects it and nothing commits",
		],
		[
			'git commit -m "msg" -- --no-verify',
			"a path named that, past the -- separator",
		],
		[
			'git commit -m "never --no-verify" -- a.md',
			"the flag named inside the commit message",
		],
		['echo "git commit --no-verify"', "text that merely mentions it"],
		['{ git commit -m "msg" -- a.md; }', "a plain commit in a brace group"],
		[
			'if true; then git commit -m "msg" -- a.md; fi',
			"a plain commit in an if",
		],
	])("%s — %s", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it("is denied mid-merge too — a merge never needs the hooks skipped", () => {
		writes();
		git(shared, "checkout", "-q", "-b", "other");
		fs.writeFileSync(path.join(shared, "a.md"), "other\n");
		git(shared, "commit", "-qm", "other", "--", "a.md");
		git(shared, "checkout", "-q", "main");
		fs.writeFileSync(path.join(shared, "a.md"), "main\n");
		git(shared, "commit", "-qm", "main", "--", "a.md");
		expect(() => git(shared, "merge", "other")).toThrow();
		expect(verdict("git commit --no-verify")).toBe("deny");
	});

	it("does not read --no-edit as --no-verify", () => {
		const reason = readDenyReason(
			'git commit --no-edit --amend -m "msg" -- a.md',
		);
		expect(reason).toContain(AMEND);
		expect(reason).not.toContain("--no-verify");
	});

	it("is denied in a linked worktree too (mantahostels#1213)", () => {
		expect(verdict('git commit --no-verify -m "msg"', worktree)).toBe("deny");
		expect(verdict('git commit -n -m "msg"', worktree)).toBe("deny");
		expect(
			verdict(`git -C ${worktree} commit --no-verify -m "m"`, shared),
		).toBe("deny");
	});

	it("is denied mid-merge in a worktree too — both stand-downs at once", () => {
		writes();
		git(worktree, "checkout", "-q", "-b", "wt-other");
		fs.writeFileSync(path.join(worktree, "a.md"), "other\n");
		git(worktree, "commit", "-qm", "other", "--", "a.md");
		git(worktree, "checkout", "-q", "side");
		fs.writeFileSync(path.join(worktree, "a.md"), "side\n");
		git(worktree, "commit", "-qm", "side", "--", "a.md");
		expect(() => git(worktree, "merge", "wt-other")).toThrow();
		expect(verdict("git commit --no-verify", worktree)).toBe("deny");
	});

	it("is still allowed in an unrelated repository", () => {
		expect(verdict('git commit --no-verify -m "msg"', elsewhere)).toBe("allow");
		expect(verdict(`git -C ${elsewhere} commit --no-verify -m "m"`)).toBe(
			"allow",
		);
	});
});

describe("`git commit --amend` is denied where HEAD is already pushed (#4384)", () => {
	it.each([
		['git commit --amend -m "msg"', "the full spelling"],
		["git commit --amend --no-edit", "the common no-edit form"],
		["git commit --amend", "no other flag at all"],
		['git commit --amend -m "msg" -- a.md', "with a pathspec"],
		["git commit --am --no-edit", "--am, the shortest unambiguous prefix"],
		["git commit --ame --no-edit", "--ame"],
		["git commit --amen --no-edit", "--amen"],
		['git commit -v --amend -m "msg"', "behind an unrelated flag"],
	])("%s — %s", (command) => {
		expect(verdict(command)).toBe("deny");
	});

	it("the refusal names the pushed ref and the follow-up commit", () => {
		const reason = readDenyReason("git commit --amend --no-edit");
		expect(reason).toContain(`${AMEND}, as \`HEAD\` is on \`origin/main\``);
		expect(reason).toContain("non-fast-forward");
		expect(reason).toContain('git commit -m "…" -- <paths>');
	});

	it("allows an amend after an earlier commit in the same command and tree, whose new commit it amends", () => {
		expect(
			verdict(
				'git commit -m "one" -- docs/x.md && git commit --amend --no-edit',
			),
		).toBe("allow");
		expect(
			verdict(
				`git -C ${worktree} commit -m "one" -- a.md && git -C ${worktree} commit --amend --no-edit`,
			),
		).toBe("allow");
	});

	it("still denies an amend after an earlier commit in a different tree", () => {
		expect(
			readDenyReason(
				`git -C ${worktree} commit -m "one" -- a.md && git commit --amend --no-edit`,
			),
		).toContain(`${AMEND}, as \`HEAD\` is on \`origin/main\``);
	});

	it("still denies an amend whose earlier commit was itself refused", () => {
		expect(
			readDenyReason(
				'git commit -n -m "one" -- docs/x.md && git commit --amend --no-edit',
			),
		).toContain(NO_VERIFY);
	});

	it("judges a branch with an upstream against that upstream", () => {
		writes();
		git(shared, "checkout", "-q", "-b", "spike/x");
		fs.writeFileSync(path.join(shared, "a.md"), "spike\n");
		git(shared, "commit", "-qm", "spike", "--", "a.md");
		pushHead(shared, "origin/spike/x");
		git(shared, "config", "remote.origin.url", shared);
		git(
			shared,
			"config",
			"remote.origin.fetch",
			"+refs/heads/*:refs/remotes/origin/*",
		);
		git(shared, "branch", "-q", "--set-upstream-to=origin/spike/x");
		expect(readDenyReason("git commit --amend --no-edit")).toContain(
			`${AMEND}, as \`HEAD\` is on \`origin/spike/x\``,
		);
	});

	it("is denied where HEAD is strictly behind the pushed ref", () => {
		writes();
		fs.writeFileSync(path.join(shared, "a.md"), "pushed\n");
		git(shared, "commit", "-qm", "pushed", "--", "a.md");
		pushHead();
		git(shared, "reset", "-q", "--hard", "HEAD~1");
		expect(readDenyReason("git commit --amend --no-edit")).toContain(
			`${AMEND}, as \`HEAD\` is on \`origin/main\``,
		);
	});

	it("is denied in a linked worktree too, whose HEAD is pushed", () => {
		expect(readDenyReason("git commit --amend --no-edit", worktree)).toContain(
			AMEND,
		);
		expect(
			readDenyReason(`git -C ${worktree} commit --amend --no-edit`, shared),
		).toContain(AMEND);
	});

	it("reads a session worktree's own queue ref (#4458)", () => {
		writes();
		const session = path.join(shared, ".claude", "worktrees", "q");
		git(shared, "worktree", "add", "-q", "--detach", session);
		fs.writeFileSync(path.join(session, "a.md"), "queued\n");
		git(session, "commit", "-qm", "queued", "--", "a.md");
		pushHead(session, "origin/queue/q");
		expect(readDenyReason("git commit --amend --no-edit", session)).toContain(
			"as `HEAD` is on `origin/queue/q`",
		);
	});

	it("allows an amend of a commit not yet pushed", () => {
		writes();
		pushHead();
		fs.writeFileSync(path.join(shared, "a.md"), "unpushed\n");
		git(shared, "commit", "-qm", "unpushed", "--", "a.md");
		expect(verdict("git commit --amend --no-edit")).toBe("allow");
		expect(logged()).toBe("");
	});

	it("allows, and records, an amend where git cannot say whether HEAD is pushed", () => {
		writes();
		expect(verdict("git commit --amend --no-edit")).toBe("allow");
		expect(logged()).toMatch(
			/git could not say whether HEAD in .* is pushed — the amend allowed unchecked/,
		);
	});

	it("stands down mid-merge, where the commit being amended is the replay's", () => {
		writes();
		git(shared, "checkout", "-q", "-b", "other");
		fs.writeFileSync(path.join(shared, "a.md"), "other\n");
		git(shared, "commit", "-qm", "other", "--", "a.md");
		git(shared, "checkout", "-q", "main");
		fs.writeFileSync(path.join(shared, "a.md"), "main\n");
		git(shared, "commit", "-qm", "main", "--", "a.md");
		pushHead();
		expect(() => git(shared, "merge", "other")).toThrow();
		expect(verdict("git commit --amend --no-edit")).toBe("allow");
	});

	it("is still allowed in an unrelated repository", () => {
		expect(verdict("git commit --amend --no-edit", elsewhere)).toBe("allow");
	});

	it.each([
		['git commit -m "msg" -- a.md', "an ordinary pathspec commit"],
		[
			'git commit --allow-empty -m "msg" -- a.md',
			"--allow-empty, which shares only the first two letters",
		],
		['git commit --author "a <a@b.c>" -m "m" -- a.md', "--author"],
		['git commit -m "amend the figures" -- a.md', "the word inside a message"],
	])("allows %s — %s", (command) => {
		expect(verdict(command)).not.toBe("deny");
	});
});

describe("`git commit -a` is denied — it sweeps in every dirty tracked file", () => {
	const Sweeps = "This commit form sweeps in every dirty tracked file";

	it.each([
		['git commit -a -m "msg"', "-a"],
		['git commit -am "msg"', "-am, bundled with the message"],
		['git commit --all -m "msg"', "--all"],
		['git commit -v -a -m "msg"', "behind an unrelated flag"],
		[
			'git commit -m "one" -- docs/x.md && git commit -am "two"',
			"later in a chain",
		],
		[
			'flock /l -c "true\ngit commit -am fix"',
			"a -c string's later line (#4978)",
		],
		['flock /l -c "true; git commit -am fix"', "a -c string's later command"],
	])("%s — %s", (command) => {
		expect(readDenyReason(command)).toContain(Sweeps);
	});

	it("says to commit by pathspec instead", () => {
		const reason = readDenyReason('git commit -am "msg"');
		expect(reason).toContain(`${Sweeps}: git commit -am "…"`);
		expect(reason).toContain('git commit -m "…" -- <paths>');
	});

	it("is denied in a linked worktree too", () => {
		expect(readDenyReason('git commit -am "msg"', worktree)).toContain(Sweeps);
		expect(
			readDenyReason(`git -C ${worktree} commit --all -m "msg"`, shared),
		).toContain(Sweeps);
	});

	it("stands down mid-sequence", () => {
		writes();
		fs.mkdirSync(path.join(shared, ".git", "rebase-merge"), {
			recursive: true,
		});
		expect(verdict('git commit -am "msg"')).not.toBe("deny");
	});

	it("leaves -i/--include alone, which commits only what it names", () => {
		expect(verdict('git commit -i -m "msg" -- docs/x.md')).toBe("allow");
		expect(verdict('git commit --include -m "msg" -- docs/x.md')).toBe("allow");
	});

	it("is outranked by the --no-verify deny", () => {
		const reason = readDenyReason('git commit --no-verify -a -m "msg"');
		expect(reason).toContain(NO_VERIFY);
		expect(reason).not.toContain(Sweeps);
	});

	it("is outranked by the closing-keyword deny", () => {
		const reason = readDenyReason('git commit -am "Fixes #12"');
		expect(reason).toContain(CLOSES);
		expect(reason).not.toContain(Sweeps);
	});

	it("outranks the amend deny", () => {
		expect(readDenyReason("git commit -a --amend --no-edit")).toContain(Sweeps);
	});

	it("is still allowed in an unrelated repository", () => {
		expect(verdict('git commit -am "msg"', elsewhere)).toBe("allow");
	});
});

describe("`git merge --no-verify` is denied on the same reasoning (mantahostels#1705)", () => {
	it.each([
		['git merge other -m "msg"', "no flag at all"],
		["git merge --squash other", "a merge with an unrelated flag"],
		["git merge --abort", "clearing a refused merge"],
		["git merge --continue", "finishing a conflicted one"],
		[
			"git merge -n other",
			"-n, which under `git merge` is --no-stat and skips no gate",
		],
		["git merge --no-stat other", "the same flag spelled in full"],
		["git merge --no-commit other", "a different --no- flag"],
		[
			'git merge -m "never --no-verify" other',
			"the flag named inside the merge message",
		],
		[
			"git merge -m --no-verify other",
			"the flag taken as -m's value, which is what gitValueFlags is for",
		],
		["git merge --log other", "an optional-argument flag on its own"],
		["git merge -X ours other", "a strategy option carrying a real value"],
		['echo "git merge --no-verify"', "text that merely mentions it"],
	])("%s — %s, so it is allowed", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it.each([
		["git merge --no-verify other", "the full spelling"],
		['git merge --no-verify -m "msg" other', "carrying a message"],
		["git fetch && git merge --no-verify other", "later in a chain"],
	])("%s — %s", (command) => {
		expect(verdict(command)).toBe("deny");
	});

	it.each([
		["git merge --log --no-verify other", "--log, whose argument is optional"],
		["git merge -S --no-verify other", "-S, likewise"],
		["git merge --gpg-sign --no-verify other", "the same flag spelled in full"],
		["git merge -Skey --no-verify other", "-S with its key stuck on"],
	])("%s — %s, still denied", (command) => {
		expect(verdict(command)).toBe("deny");
	});

	it.each([
		["git merge -X --no-verify other", "a strategy option"],
		["git merge -s --no-verify other", "a strategy name"],
		["git merge --into-name --no-verify other", "the merged-into name"],
		["git merge --cleanup --no-verify other", "a cleanup mode"],
	])("%s — %s swallows --no-verify, so it is allowed", (command) => {
		// Measured at #302: git takes --no-verify as the value, and the hooks run.
		expect(verdict(command)).toBe("allow");
	});

	it("names the merge hook the flag skips", () => {
		const msg = readDenyReason("git merge --no-verify other");
		expect(msg).toContain("secrets scan");
		expect(msg).toContain("pre-merge-commit");
	});

	it("is denied in a linked worktree too, as the commit spelling is", () => {
		expect(verdict("git merge --no-verify other", worktree)).toBe("deny");
	});

	it("is still allowed in an unrelated repository", () => {
		expect(verdict("git merge --no-verify other", elsewhere)).toBe("allow");
	});
});

describe("`--no-verify` is denied on rebase, cherry-pick and revert (mantahostels#1706)", () => {
	it.each([
		["git rebase main", "no flag at all"],
		["git rebase --continue", "finishing a conflicted rebase"],
		["git rebase --abort", "clearing a refused one"],
		["git cherry-pick abc123", "a plain cherry-pick"],
		["git cherry-pick --abort", "clearing a refused one"],
		["git revert --no-edit HEAD", "a plain revert"],
		[
			"git rebase -n main",
			"-n, which under `git rebase` is --no-stat and skips no gate",
		],
		[
			"git cherry-pick -n abc123",
			"-n, which here is --no-commit — the replay is finished by a gated commit",
		],
		["git revert -n HEAD", "the same flag under revert"],
		["git cherry-pick --no-commit abc123", "that flag spelled in full"],
		["git rebase --no-stat main", "a different --no- flag"],
		["git cherry-pick -m 1 abc123", "the mainline number, which -m takes here"],
		[
			"git cherry-pick -m --no-verify abc123",
			"the flag swallowed as -m's mainline value",
		],
		["git rebase --onto main side", "--onto, which takes a real value"],
		["git rebase -x --no-verify main", "the flag swallowed as -x's command"],
		["git rebase -C --no-verify main", "the same, as -C's context count"],
		['echo "git rebase --no-verify"', "text that merely mentions it"],
	])("%s — %s, so it is allowed", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it.each([
		["git rebase --no-verify main", "rebase, the full spelling"],
		["git rebase --no-veri main", "rebase's shortest unambiguous prefix"],
		["git cherry-pick --no-verify abc123", "cherry-pick, the full spelling"],
		["git revert --no-verify HEAD", "revert, the full spelling"],
		["git fetch && git rebase --no-verify main", "later in a chain"],
	])("%s — %s", (command) => {
		expect(verdict(command)).toBe("deny");
	});

	it("denies a cherry-pick/revert flag today's git does not have", () => {
		expect(verdict("git cherry-pick --no-verify abc123")).toBe("deny");
		expect(verdict("git cherry-pick --no-v abc123")).toBe("allow");
		expect(verdict("git revert --no-ver HEAD")).toBe("allow");
	});

	it.each([
		[
			"git rebase -S --no-verify main",
			"a signing flag with no value of its own",
		],
		["git rebase -m --no-verify main", "-m, which under rebase is --merge"],
		[
			"git cherry-pick -x --no-verify abc123",
			"a boolean flag under cherry-pick",
		],
	])("%s — %s, still denied", (command) => {
		expect(verdict(command)).toBe("deny");
	});

	it("is denied in a linked worktree too, as the other spellings are", () => {
		expect(verdict("git rebase --no-verify main", worktree)).toBe("deny");
	});

	it("is still allowed in an unrelated repository", () => {
		expect(verdict("git cherry-pick --no-verify abc123", elsewhere)).toBe(
			"allow",
		);
	});
});

describe("`--no-verify` is denied on `git am` (mantahostels#1707)", () => {
	it.each([
		["git am patch.mbox", "no flag at all"],
		["git am --abort", "clearing a refused apply"],
		["git am --skip", "skipping the patch it stopped on"],
		["git am -3 patch.mbox", "the three-way fallback"],
		[
			"git am -n patch.mbox",
			"-n, which under `git am` is --no-scissors and skips no gate",
		],
		["git am --no-scissors patch.mbox", "that flag spelled in full"],
		["git am --no-utf8 patch.mbox", "a different --no- flag"],
		[
			"git am --directory --no-verify patch.mbox",
			"the flag swallowed as --directory's value, exactly as git reads it",
		],
		["git am -p --no-verify patch.mbox", "the same, under -p's strip count"],
		['echo "git am --no-verify"', "text that merely mentions it"],
	])("%s — %s, so it is allowed", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it.each([
		["git am --no-verify patch.mbox", "the full spelling"],
		["git am --no-v patch.mbox", "am's shortest unambiguous prefix"],
		["git am --no-ver patch.mbox", "a prefix in between"],
		["git am -3 --no-verify patch.mbox", "after a boolean flag"],
		["git fetch && git am --no-verify patch.mbox", "later in a chain"],
	])("%s — %s", (command) => {
		expect(verdict(command)).toBe("deny");
	});

	it("names pre-applypatch in the deny, so the reader knows what was skipped", () => {
		const reason = readDenyReason("git am --no-verify patch.mbox");
		expect(reason).toContain("pre-applypatch");
		expect(reason).toContain("There is no override, deliberately");
	});

	it("is denied in a linked worktree too, as the other spellings are", () => {
		expect(verdict("git am --no-verify patch.mbox", worktree)).toBe("deny");
	});

	it("is still allowed in an unrelated repository", () => {
		expect(verdict("git am --no-verify patch.mbox", elsewhere)).toBe("allow");
	});
});

describe("the rule reaches a session BEFORE it mis-commits (mantahostels#1647)", () => {
	const plainCommitRules = [
		"commit-pathspec",
		"commit-show-diff",
		"commit-message",
		"push-cadence",
	];
	it("a correct pathspec commit is handed the rule and NOT refused", () => {
		const d = judge('git commit -m "x" -- a.md');
		expect(verdictOf(d)).toBe("allow");
		expect(handed(d)).toEqual(plainCommitRules);
		expect(said(d)).toBe("");
	});

	it.each([
		["COMMIT BY PATHSPEC", "the operative instruction itself"],
		["git add -N", "the exception for a file git does not track"],
		["#1539", "the working-tree hazard"],
		["NEVER AMEND A PUSHED COMMIT", "the amend deny's rule"],
		["stand down mid-merge", "where the guard stands down"],
		["advisory", "the silence condition: a warn does not stop the commit"],
	])("the injection still carries %s — %s", (clause) => {
		expect(handedProse(judge('git commit -m "x" -- a.md'))).toContain(clause);
	});

	it("a warn outranks it: the warn hands over no rules", () => {
		writes();
		fs.writeFileSync(path.join(shared, "new.md"), "new\n");
		const d = judge('git commit -m "x" -- new.md');
		expect(handed(d)).toEqual([]);
		expect(said(d)).toContain("git does not track yet");
		expect(said(d)).not.toContain("COMMIT BY PATHSPEC");
	});

	it("a deny carries its own refusal, not the rule", () => {
		const d = judge('git commit -n -m "x" -- a.md');
		expect(readDenyReason('git commit -n -m "x" -- a.md')).toContain(NO_VERIFY);
		expect(handed(d)).toEqual([]);
	});

	it.each([
		["git merge other", "the merge family stages no pathspec"],
		["git rebase main", "nor does a rebase"],
		["git cherry-pick HEAD", "nor a cherry-pick"],
		["git push origin main", "not an index command at all"],
		["npm run test", "not git at all"],
	])("%s is handed nothing — %s", (command) => {
		expect(judge(command)).toBeNull();
	});

	it("a payload with no session id is still handed the rules to render", () => {
		expect(handed(judge('git commit -m "x" -- a.md', shared, null))).toEqual(
			plainCommitRules,
		);
	});

	it.each([
		["SHOW THE DIFF", "the diff limb"],
		["Conventional", "the banned prefix"],
		["AT MOST 72 CHARACTERS", "the subject's cap"],
		["THE BODY GIVES THE WHY", "where the why goes"],
		["Push before the turn's", "the push owed this turn"],
		["why the push is held", "the one alternative to pushing"],
	])("the injection carries %s — %s", (clause) => {
		expect(handedProse(judge('git commit -m "x" -- a.md'))).toContain(clause);
	});

	it.each([
		['node scripts/commit-paths.js -m "x" -- a.md', "the house commit route"],
		[
			'node "$CLAUDE_PROJECT_DIR"/scripts/commit-paths.js -m "x" -- a.md',
			"spelled at the project root",
		],
	])(
		"%s is handed the show-the-diff, message and push rules alone — %s",
		(command) => {
			expect(handed(judge(command))).toEqual([
				"commit-show-diff",
				"commit-message",
				"push-cadence",
			]);
		},
	);

	it("a node script that is not commit-paths.js is handed nothing", () => {
		expect(judge("node scripts/other.js -m x -- a.md")).toBeNull();
	});

	it("hands a root .md commit the act and push rules and nothing else", () => {
		const d = judge('git commit -m "x" -- a.md');
		expect(handed(d)).toEqual(plainCommitRules);
		const pathless = handedText(d).replaceAll(
			path.resolve(__dirname, "..", ".."),
			"",
		);
		expect(Buffer.byteLength(pathless, "utf8")).toBeLessThan(2450);
	});
});

describe("mid-sequence, the amend deny stands down", () => {
	beforeEach(() => {
		writes();
		pushHead();
	});

	it.each([
		["rebase-merge", "an interactive rebase"],
		["rebase-apply", "a `git am`-style rebase"],
	])("%s marks %s in progress", (marker) => {
		fs.mkdirSync(path.join(shared, ".git", marker), { recursive: true });
		expect(verdict("git commit --amend --no-edit")).toBe("allow");
	});

	it.each([
		["CHERRY_PICK_HEAD", "a cherry-pick"],
		["REVERT_HEAD", "a revert"],
	])("%s marks %s in progress", (marker) => {
		fs.writeFileSync(
			path.join(shared, ".git", marker),
			git(shared, "rev-parse", "HEAD"),
		);
		expect(verdict("git commit --amend --no-edit")).toBe("allow");
	});
});

describe("text that merely mentions a commit is not a commit", () => {
	it.each([
		['grep -rn "git commit -n" docs/', "a search"],
		["echo 'git commit -n foo'", "a single-quoted mention"],
		['echo "a | git commit -n"', "a pipe inside a quoted string"],
		["cat <<EOF > f.md\ngit commit -n foo\nEOF", "a heredoc body"],
		[
			"cat <<'EOF' > f.md\ngit commit -n foo\nEOF",
			"a quoted heredoc delimiter",
		],
	])("%s — %s", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it("<< inside a quoted string does not open a heredoc", () => {
		expect(verdict('echo "a << b"\ngit commit -n foo')).toBe("deny");
		expect(readDenyReason('echo "a << b"\ngit commit -n foo')).toContain(
			"everywhere else: git commit -n foo",
		);
	});

	it("leaves git subcommands it has no business in alone", () => {
		for (const command of [
			"git status",
			"git diff --cached",
			"git log --oneline",
			"git worktree add -b sync /tmp/wt main",
		]) {
			expect(verdict(command)).toBe("allow");
		}
	});
});

describe("trees this guard has no business in", () => {
	it("an unrelated repository is left alone", () => {
		expect(verdict(`git -C ${elsewhere} commit -n -m "msg"`)).toBe("allow");
		expect(verdict('git commit -n -m "msg"', elsewhere)).toBe("allow");
	});

	it("resolves a leading cd, so the tree is judged not the caller's cwd", () => {
		expect(verdict(`cd ${shared} && git commit -n -m "msg"`, elsewhere)).toBe(
			"deny",
		);
		expect(
			readDenyReason(`cd ${shared} && git commit -n -m "msg"`, elsewhere),
		).toContain('everywhere else: git commit -n -m "…"');
	});

	it("resolves git -C, including from inside a worktree", () => {
		expect(verdict(`git -C ${elsewhere} commit -n -m "msg"`, worktree)).toBe(
			"allow",
		);
		expect(
			readDenyReason(`git -C ${shared} commit -n -m "msg"`, worktree),
		).toContain(NO_VERIFY);
	});

	it("judges a worktree spelt through $CLAUDE_JOB_DIR instead of failing open on it", () => {
		writes();
		const env = { CLAUDE_JOB_DIR: dir };
		git(shared, "worktree", "add", "-q", "-b", "recipe", path.join(dir, "tmp"));
		expect(
			readDenyReason(
				'cd "$CLAUDE_JOB_DIR/tmp" && git commit -n -m "msg"',
				elsewhere,
				env,
			),
		).toContain(NO_VERIFY);
		expect(logged()).toBe("");
	});

	it("resolves a quoted literal path through the quote masking", () => {
		expect(
			readDenyReason(`cd "${shared}" && git commit -n -m "msg"`, elsewhere),
		).toContain(NO_VERIFY);
		expect(
			readDenyReason(`git -C "${shared}" commit -n -m "msg"`, elsewhere),
		).toContain(NO_VERIFY);
	});

	it("fails open on a path it genuinely cannot resolve", () => {
		expect(verdict('cd "$(mktemp -d)" && git commit -n -m "msg"')).toBe(
			"allow",
		);
		expect(verdict('D=$(mktemp -d); cd "$D" && git commit -n -m "msg"')).toBe(
			"allow",
		);
	});
});

describe("a commit form it cannot judge is recorded, not just allowed", () => {
	it("logs a commit whose working tree cannot be resolved", () => {
		run('cd $TARGET && git commit -n -m "x"');
		expect(logged()).toMatch(
			/could not resolve the working tree for a git commit/,
		);
	});

	it("says nothing about an unresolvable cd carrying no commit at all", () => {
		run("cd $TARGET && npm run build");
		expect(logged()).toBe("");
	});

	it("says nothing about a commit in a directory that is in no repo (mantahostels#253)", () => {
		const opaque = mkDirOutsideRepo("not-a-repo-");
		try {
			run(`git -C ${opaque} commit -n -m "x"`, shared, "test");
		} finally {
			fs.rmSync(opaque, { recursive: true, force: true });
		}
		expect(logged()).toBe("");
	});

	it("logs a commit where git failed for some other reason (mantahostels#253)", () => {
		const broken = path.join(scratch(), "broken-repo");
		fs.mkdirSync(broken);
		fs.writeFileSync(
			path.join(broken, ".git"),
			`gitdir: ${path.join(dir, "no-such-gitdir")}\n`,
		);
		run(`git -C ${broken} commit -n -m "x"`, shared, "test");
		expect(logged()).toMatch(
			/git could not answer for .*broken-repo — a git commit there was allowed unchecked/,
		);
	});

	it("says nothing about a commit in a directory that does not exist", () => {
		run(`git -C ${path.join(dir, "gone")} commit -n -m "x"`);
		expect(logged()).toBe("");
	});
});

describe("an unset variable in the target is the cwd (#312, #326)", () => {
	const unsetLine =
		"`$UNSET_326` is unset in this call; shell variables do not carry over between Bash calls.";

	it.each([
		[AMEND, 'cd "$UNSET_326" && git commit --amend -m "x" -- a.md'],
		[NO_VERIFY, 'git -C "$UNSET_326" commit --no-verify -m "x" -- a.md'],
		[NO_VERIFY, 'git -C "$UNSET_326" merge --no-verify topic'],
		[CLOSES, 'git -C "$UNSET_326" commit -m "Fixes #1" -- a.md'],
	])(
		"refuses with %s, naming the variable after the framing line",
		(framing, command) => {
			const r = readDenyReason(command);
			const from = r.slice(r.indexOf(framing)).split("\n\n");
			expect(from[1]).toBe(unsetLine);
			expect(from[2]).not.toBe("");
			expect(logged()).toBe("");
		},
	);

	it("keeps the tree scope of the cwd it lands in", () => {
		expect(
			readDenyReason('git -C "$UNSET_326" commit -n -m "x" -- a.md', worktree),
		).toContain(unsetLine);
		expect(verdict('git -C "$UNSET_326" commit -n -m "x"', elsewhere)).toBe(
			"allow",
		);
	});

	it("judges the untracked-pathspec and directory warns there too", () => {
		writes();
		fs.mkdirSync(path.join(shared, "d"));
		fs.writeFileSync(path.join(shared, "d", "old.md"), "old\n");
		git(shared, "add", "d/old.md");
		git(shared, "commit", "-qm", "d");
		fs.writeFileSync(path.join(shared, "d", "old.md"), "edited\n");
		fs.writeFileSync(path.join(shared, "d", "new.md"), "new\n");
		expect(run('git -C "$UNSET_326" commit -m "x" -- d/new.md')).toContain(
			"git does not track yet",
		);
		expect(run('git -C "$UNSET_326" commit -m "x" -- d')).toContain(
			"does not track yet",
		);
	});

	it("adds no line where no variable reached the tree", () => {
		expect(readDenyReason('git commit -n -m "x"')).not.toContain(
			"is unset in this call",
		);
		expect(readDenyReason('W=""; git -C "$W" commit -n -m "x"')).not.toContain(
			"is unset in this call",
		);
	});

	it("keeps the logged fail-open for a $(…) target", () => {
		expect(verdict('cd "$(pwd)" && git commit -n -m "x"')).toBe("allow");
		expect(logged()).toMatch(
			/could not resolve the working tree for a git commit/,
		);
	});
});

describe("the doc-map rule's scope", () => {
	it("is the pattern the doc-map pre-commit row arms on", () => {
		const own = /const DOC_MAP_SCOPE =\s*\/(.+)\/;/.exec(
			fs.readFileSync(path.resolve(__dirname, "commit-form.js"), "utf8"),
		);
		const row = GATES.find((g) => g.id === "doc-map");
		expect(row && "pattern" in row.arm).toBe(true);
		expect(own?.[1]).toBe(
			row && "pattern" in row.arm ? row.arm.pattern.source : "",
		);
	});
});
