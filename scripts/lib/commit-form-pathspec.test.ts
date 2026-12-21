// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	dir,
	git,
	logged,
	NO_VERIFY,
	readDenyReason,
	run,
	scratch,
	shared,
	verdict,
	worktree,
	writes,
} from "./commit-form-testkit.ts";

describe("a commit's pathspec words are read apart from its option values", () => {
	beforeEach(writes);

	it("does not read an option's value as a pathspec", () => {
		for (const [command, file] of [
			["git commit -m msg", "msg"],
			['git commit --message "msg"', "msg"],
			["git commit -F msgfile", "msgfile"],
			["git commit -t template.txt", "template.txt"],
		]) {
			fs.writeFileSync(path.join(shared, file), "x\n");
			expect(verdict(command)).toBe("allow");
		}
	});

	it("reads a value glued to its flag without eating the next word", () => {
		fs.writeFileSync(path.join(shared, "new.md"), "new\n");
		expect(verdict("git commit -mmsg new.md")).toBe("warn");
	});

	it("reads a flag-shaped word after -- as the pathspec it is", () => {
		fs.writeFileSync(path.join(shared, "-weird-file"), "x\n");
		expect(verdict('git commit -m "msg" -- -weird-file')).toBe("warn");
	});
});

describe("a multi-line commit message leaves the pathspec in view", () => {
	const cases: [string, string][] = [
		[
			"a quoted message spanning lines",
			'git commit -m "Subject line\n\nBody."',
		],
		[
			"the heredoc-through-a-command-substitution form",
			"git commit -m \"$(cat <<'EOF'\nSubject line\n\nBody.\nEOF\n)\"",
		],
		[
			"a message body carrying a shell metacharacter",
			'git commit -m "Subject line\n\nBody (with parens); and more."',
		],
		[
			"a message whose first line is a single word",
			'git commit -m "Subject\n\nBody."',
		],
	];

	it.each(cases)("%s — reads the pathspec after it", (_label, command) => {
		writes();
		fs.writeFileSync(path.join(shared, "new.md"), "new\n");
		const msg = run(`${command} -- new.md`);
		expect(msg).toContain("new.md");
		expect(msg).not.toContain("Subject");
	});

	it.each(cases)(
		"%s — reads no word of it as a pathspec",
		(_label, command) => {
			writes();
			for (const word of ["Subject", "line", "Body."])
				fs.writeFileSync(path.join(shared, word), "x\n");
			expect(verdict(command)).toBe("allow");
		},
	);

	it("still denies --no-verify carrying a multi-line message", () => {
		expect(
			readDenyReason('git commit -n -m "Subject line\n\nBody."'),
		).toContain(NO_VERIFY);
	});
});

const expectScriptAheadOfAddN = (out: string) => {
	const script = out.indexOf("node scripts/commit-paths.js");
	expect(script).toBeGreaterThan(-1);
	expect(out.indexOf("git add -N <path>")).toBeGreaterThan(script);
};

describe("the untracked-path warn spells the commit script where it is installed (#343)", () => {
	it("spells the script at the plugin root in an install's warn", () => {
		writes();
		const root = path.join(scratch(), "plugin");
		fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(root, "scripts", "commit-paths.js"), "");
		fs.writeFileSync(path.join(shared, "new.md"), "new\n");
		expect(
			run('git commit -m "x" -- new.md', shared, "test", {
				WFC_SCRIPT_ROOT: root,
			}),
		).toContain(`node ${root}/scripts/commit-paths.js`);
	});
});

describe("a pathspec commit warns when it names a path git does not track", () => {
	const newFile = (rel: string, text = "new\n") => {
		fs.mkdirSync(path.dirname(path.join(shared, rel)), { recursive: true });
		fs.writeFileSync(path.join(shared, rel), text);
	};

	it("names the untracked path and hands back the commit script, then the add -N escape (#587)", () => {
		writes();
		newFile("new.md");
		const out = run('git commit -m "x" -- new.md');
		expect(out).toContain("git does not track yet");
		expect(out).toContain("new.md");
		expectScriptAheadOfAddN(out);
		expect(out).toContain("#1612");
	});

	it("says nothing when every path named is already tracked", () => {
		expect(verdict('git commit -m "x" -- a.md')).toBe("allow");
	});

	it("warns when one untracked path rides along with a tracked one", () => {
		writes();
		newFile("new.md");
		expect(verdict('git commit -m "x" -- a.md new.md')).toBe("warn");
	});

	it("warns without the -- separator too", () => {
		writes();
		newFile("new.md");
		expect(verdict('git commit -m "x" new.md')).toBe("warn");
	});

	it("warns on a directory holding nothing git tracks", () => {
		writes();
		newFile("fresh/new.md");
		expect(verdict('git commit -m "x" -- fresh')).toBe("warn");
	});

	it("leaves a directory git already tracks something in to mantahostels#1651", () => {
		writes();
		newFile("also-new.md");
		const out = run('git commit -m "x" -- .');
		expect(out).not.toContain("#1612");
		expect(out).toContain("#1651");
	});

	it("says nothing about a path that is not there at all", () => {
		expect(verdict('git commit -m "msg" -- -weird-file')).toBe("allow");
		expect(verdict('git commit -m "msg" -- typo.md')).toBe("allow");
	});

	it("warns on an ignored path too, and offers the -f the escape needs", () => {
		writes();
		fs.writeFileSync(path.join(shared, ".gitignore"), "ignored.md\n");
		git(shared, "add", ".gitignore");
		git(shared, "commit", "-qm", "ignore");
		newFile("ignored.md");
		expect(run('git commit -m "x" -- ignored.md')).toContain("git add -f -N");
	});

	it("says nothing when the pathspec word's text cannot be read", () => {
		writes();
		newFile("new.md");
		expect(verdict('git commit -m "x" -- "$PATHS"')).toBe("allow");
	});

	it("is outranked by the --no-verify deny in the same command", () => {
		writes();
		newFile("new.md");
		expect(verdict('git commit --no-verify -m "x" -- new.md')).toBe("deny");
		expect(readDenyReason('git commit --no-verify -m "x" -- new.md')).toContain(
			NO_VERIFY,
		);
	});

	it("is suppressed mid-merge, where git refuses a partial commit itself", () => {
		writes();
		newFile("new.md");
		fs.writeFileSync(
			path.join(shared, ".git", "MERGE_HEAD"),
			git(shared, "rev-parse", "HEAD"),
		);
		expect(verdict('git commit -m "x" -- new.md')).toBe("allow");
	});

	it("binds in a linked worktree too", () => {
		writes();
		fs.writeFileSync(path.join(worktree, "new.md"), "new\n");
		expect(verdict('git commit -m "x" -- new.md', worktree)).toBe("warn");
	});

	it("leaves a word git cannot answer for unjudged, and records it", () => {
		expect(
			verdict(`git commit -m "x" -- ${path.join(dir, "outside.md")}`),
		).toBe("allow");
		expect(logged()).toContain("left unjudged for mantahostels#1612");
	});

	it("needs no session id", () => {
		writes();
		newFile("new.md");
		expect(run('git commit -m "x" -- new.md', shared, null)).toContain(
			"git does not track yet",
		);
	});
});

describe("a pathspec commit warns when a directory word leaves a new file behind", () => {
	const newFile = (rel: string, text = "new\n") => {
		fs.mkdirSync(path.dirname(path.join(shared, rel)), { recursive: true });
		fs.writeFileSync(path.join(shared, rel), text);
	};

	const mixedDir = () => {
		fs.mkdirSync(path.join(shared, "docs"), { recursive: true });
		fs.writeFileSync(path.join(shared, "docs", "old.md"), "old\n");
		git(shared, "add", "docs/old.md");
		git(shared, "commit", "-qm", "docs");
		fs.writeFileSync(path.join(shared, "docs", "old.md"), "edited\n");
		newFile("docs/new.md");
	};

	it("names the untracked file left behind and hands back the commit script, then the add -N escape (#587)", () => {
		writes();
		mixedDir();
		const out = run('git commit -m "x" -- docs');
		expect(out).toContain("does not track yet");
		expect(out).toContain("docs/new.md");
		expectScriptAheadOfAddN(out);
		expect(out).toContain("#1651");
	});

	it("warns, never denies — the commit still lands", () => {
		writes();
		mixedDir();
		expect(verdict('git commit -m "x" -- docs')).toBe("warn");
	});

	it("covers the repo root spelled as a dot", () => {
		writes();
		mixedDir();
		expect(run('git commit -m "x" -- .')).toContain("docs/new.md");
	});

	it("says nothing when the pathspec names tracked files alone", () => {
		writes();
		mixedDir();
		expect(verdict('git commit -m "x" -- docs/old.md')).toBe("allow");
	});

	it("says nothing when the directory holds nothing untracked", () => {
		writes();
		fs.mkdirSync(path.join(shared, "docs"), { recursive: true });
		fs.writeFileSync(path.join(shared, "docs", "old.md"), "old\n");
		git(shared, "add", "docs/old.md");
		git(shared, "commit", "-qm", "docs");
		fs.writeFileSync(path.join(shared, "docs", "old.md"), "edited\n");
		expect(verdict('git commit -m "x" -- docs')).toBe("allow");
	});

	it("says nothing when the only untracked contents are gitignored", () => {
		writes();
		fs.writeFileSync(path.join(shared, ".gitignore"), "docs/scratch/\n");
		git(shared, "add", ".gitignore");
		fs.mkdirSync(path.join(shared, "docs"), { recursive: true });
		fs.writeFileSync(path.join(shared, "docs", "old.md"), "old\n");
		git(shared, "add", "docs/old.md");
		git(shared, "commit", "-qm", "docs");
		fs.writeFileSync(path.join(shared, "docs", "old.md"), "edited\n");
		newFile("docs/scratch/junk.md");
		expect(verdict('git commit -m "x" -- docs')).toBe("allow");
	});

	it("leaves mantahostels#1612's own message and trigger untouched", () => {
		writes();
		newFile("new.md");
		const out = run('git commit -m "x" -- new.md');
		expect(out).toContain("#1612");
		expect(out).not.toContain("#1651");
	});

	it("is outranked by mantahostels#1612 when one command triggers both", () => {
		writes();
		mixedDir();
		newFile("loose.md");
		const out = run('git commit -m "x" -- docs loose.md');
		expect(out).toContain("#1612");
		expect(out).not.toContain("#1651");
	});

	it("caps a long list with a count rather than printing it whole", () => {
		writes();
		mixedDir();
		for (let i = 0; i < 14; i++) newFile(`docs/n${i}.md`);
		const out = run('git commit -m "x" -- docs');
		expect(out).toContain("and 5 more");
		expect(out).not.toContain("docs/new.md");
	});

	it("spends one budget across the whole message, not one per word", () => {
		writes();
		mixedDir();
		fs.writeFileSync(path.join(shared, "src.md"), "src\n");
		git(shared, "add", "src.md");
		git(shared, "commit", "-qm", "src");
		fs.mkdirSync(path.join(shared, "src"), { recursive: true });
		fs.writeFileSync(path.join(shared, "src", "kept.md"), "kept\n");
		git(shared, "add", "src/kept.md");
		git(shared, "commit", "-qm", "src dir");
		for (let i = 0; i < 7; i++) newFile(`docs/d${i}.md`);
		for (let i = 0; i < 8; i++) newFile(`src/s${i}.md`);
		const out = run('git commit -m "x" -- docs src');
		expect(out).toContain("and 6 more");
	});

	it("is suppressed mid-merge, like the other pathspec verdicts", () => {
		writes();
		mixedDir();
		fs.writeFileSync(
			path.join(shared, ".git", "MERGE_HEAD"),
			git(shared, "rev-parse", "HEAD"),
		);
		expect(verdict('git commit -m "x" -- docs')).toBe("allow");
	});

	it("binds in a linked worktree too", () => {
		writes();
		fs.mkdirSync(path.join(worktree, "docs"), { recursive: true });
		fs.writeFileSync(path.join(worktree, "docs", "old.md"), "old\n");
		git(worktree, "add", "docs/old.md");
		git(worktree, "commit", "-qm", "docs");
		fs.writeFileSync(path.join(worktree, "docs", "old.md"), "edited\n");
		fs.writeFileSync(path.join(worktree, "docs", "new.md"), "new\n");
		expect(verdict('git commit -m "x" -- docs', worktree)).toBe("warn");
	});

	it("says nothing when the pathspec word's text cannot be read", () => {
		writes();
		mixedDir();
		expect(verdict('git commit -m "x" -- "$PATHS"')).toBe("allow");
	});

	it("says nothing about a glob — the verdict is scoped to a directory word", () => {
		writes();
		mixedDir();
		expect(verdict(`git commit -m "x" -- 'docs/*'`)).toBe("allow");
	});

	it("needs no session id", () => {
		writes();
		mixedDir();
		expect(run('git commit -m "x" -- docs', shared, null)).toContain("#1651");
	});

	it("leaves a word git cannot answer for unjudged, and records it", () => {
		expect(verdict(`git commit -m "x" -- ${dir}`)).toBe("allow");
		expect(logged()).toContain("left unjudged for mantahostels#1651");
	});
});
