// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	git,
	hookScript,
	readIndex,
	readLog,
	run,
	runShowingHooks,
	runWith,
	sb,
	write,
} from "./lib/commit-paths-testkit.ts";
import { readText } from "./lib/file-read.js";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import { reviewTierStamp } from "./lib/review-tier-stamp.js";
import { shellQuote } from "./lib/sh-quote.mts";

describe("--check: the verdict a commit would get, nothing written (#4207)", () => {
	const runs = () => path.join(sb.dir, "pre-commit-runs");
	const countRuns = () => {
		const read = readText(runs());
		if (read.state === "unreadable") throw read.error;
		return read.state === "read"
			? read.data.split("\n").filter(Boolean).length
			: 0;
	};
	const gitDir = () => path.join(sb.repo, ".git");
	const Sid = "check-session";
	const reviewStamp = () => reviewTierStamp(gitDir(), Sid) as string;
	beforeEach(() => {
		hookScript(
			"pre-commit",
			[
				`echo "index=$GIT_INDEX_FILE" >> ${shellQuote(runs())}`,
				'if [ -f gate-refuses ]; then echo "lint: a.md:1 unused widget" >&2; exit 1; fi',
				'd="$(git rev-parse --absolute-git-dir)"',
				`printf '%s\\nunheld\\n' "$(git write-tree)" > "${reviewTierStamp("$d", Sid)}"`,
				'git write-tree > "$d/wfc-precommit-stamp"',
			].join("\n"),
		);
		hookScript(
			"commit-msg",
			`WFC_PLUGIN_ROOT=${shellQuote(ROOT)} exec sh ${shellQuote(path.join(ROOT, ".husky", "commit-msg"))} "$1"`,
		);
	});
	const check = (args: string[]) =>
		runWith(["--check", ...args], {
			...process.env,
			CLAUDE_CODE_SESSION_ID: Sid,
		});
	const checkShowingHooks = (args: string[]) =>
		runShowingHooks(["--check", ...args], {
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: Sid },
		});
	const snapshot = () => [
		readLog(),
		git("log", "--format=%H"),
		git("status", "--porcelain"),
		readIndex(),
		fs.readdirSync(gitDir()).sort(),
	];

	it("exits 3 on a gate's finding, printing it, and moves nothing", () => {
		write("a.md", "edited\n");
		write("gate-refuses");
		const before = snapshot();
		const r = checkShowingHooks(["--", "a.md"]);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("lint: a.md:1 unused widget");
		expect(r.stderr).toMatch(/a commit of these paths would be refused/);
		expect(snapshot()).toEqual(before);
	});

	it("exits 0 on clean paths, a new file included, leaving no stamp, so the real commit runs its gates again", () => {
		write("a.md", "edited\n");
		write("new.md");
		const before = snapshot();
		const r = check(["--", "a.md", "new.md"]);
		expect(r.stderr).toContain("message checks");
		expect(r.stdout).toContain(
			"every gate a commit of these paths would run passed",
		);
		expect(r.status).toBe(0);
		expect(snapshot()).toEqual(before);
		expect(fs.existsSync(path.join(gitDir(), "wfc-precommit-stamp"))).toBe(
			false,
		);
		expect(fs.existsSync(reviewStamp())).toBe(false);
		expect(countRuns()).toBe(1);

		expect(run(["-m", "real", "--", "a.md", "new.md"]).status).toBe(0);
		expect(countRuns()).toBe(2);
	});

	it("keeps a stamp holding another tree, a neighbour commit's", () => {
		write("a.md", "edited\n");
		const stamp = path.join(gitDir(), "wfc-precommit-stamp");
		hookScript("pre-commit", `echo neighbour > ${shellQuote(stamp)}`);
		expect(check(["--", "a.md"]).status).toBe(0);
		expect(fs.readFileSync(stamp, "utf8")).toBe("neighbour\n");
	});

	it("fails a 73-character subject on the message checks, and passes a short one", () => {
		write("a.md", "edited\n");
		const long = checkShowingHooks(["-m", "x".repeat(73), "--", "a.md"]);
		expect(long.status).toBe(3);
		expect(long.stderr).toMatch(/72/);
		const short = checkShowingHooks(["-m", "a short subject", "--", "a.md"]);
		expect(short.stderr).not.toContain("message checks");
		expect(short.status).toBe(0);
		expect(git("log", "--format=%s", "-1")).not.toContain("a short subject");
	});

	it("runs every gate past a refusal and names each refusing one, as a real commit does (#8350)", () => {
		write("a.md", "edited\n");
		write("gate-refuses");
		fs.mkdirSync(path.join(sb.repo, ".husky"), { recursive: true });
		fs.writeFileSync(
			path.join(sb.repo, ".husky", "commit-msg.local"),
			'echo "local: refused" >&2\nexit 1\n',
		);
		const long = "x".repeat(73);
		const r = checkShowingHooks(["-m", long, "--", "a.md"]);
		expect(r.stderr).toContain("lint: a.md:1 unused widget");
		expect(r.stderr).toContain("over the 72-character limit");
		expect(r.stderr).toContain("local: refused");
		expect(r.stdout.split("\n").filter(Boolean)).toEqual([
			"commit-paths: gate pre-commit: refused",
			"commit-paths: gate commit-msg/closing-keyword: passed",
			"commit-paths: gate commit-msg/subject: refused",
			"commit-paths: gate commit-msg/weakens-line: passed",
			"commit-paths: gate commit-msg/rulings-trailer: passed",
			"commit-paths: gate commit-msg/ruling-anchors: passed",
			"commit-paths: gate commit-msg/machinery-assessment: passed",
			"commit-paths: gate commit-msg/local: refused",
		]);
		expect(r.stderr).toContain(
			"refused by pre-commit, commit-msg/subject, commit-msg/local",
		);
		expect(r.stderr).toContain("commit-paths: not run: prepare-commit-msg — ");
		expect(r.status).toBe(3);

		const atPreCommit = runShowingHooks(["-m", long, "--", "a.md"]);
		expect(atPreCommit.stderr).toContain("lint: a.md:1 unused widget");
		expect(atPreCommit.stderr).toContain("over the 72-character limit");
		expect(atPreCommit.stderr).toContain("local: refused");
		expect(atPreCommit.stderr).toContain(
			"The message is refused too, by commit-msg/subject, commit-msg/local.",
		);
		expect(atPreCommit.status).toBe(3);
		fs.rmSync(path.join(sb.repo, "gate-refuses"));
		const atDispatch = runShowingHooks(["-m", long, "--", "a.md"]);
		expect(atDispatch.stderr).toContain("over the 72-character limit");
		expect(atDispatch.stderr).toContain("local: refused");
		expect(atDispatch.status).toBe(3);
	});

	it("judges a --patch's index, not the whole file", () => {
		hookScript(
			"pre-commit",
			'if git show :a.md | grep -q theirs; then echo "gate: theirs is in" >&2; exit 1; fi',
		);
		write("a.md", "mine\na\ntheirs\n");
		const diff = git("diff", "HEAD", "-U0", "--", "a.md");
		const patch = path.join(sb.dir, "mine.patch");
		fs.writeFileSync(patch, diff.slice(0, diff.lastIndexOf("@@ -1,0")));
		const before = snapshot();
		expect(check(["--patch", patch]).status).toBe(0);
		expect(check(["--", "a.md"]).status).toBe(3);
		expect(snapshot()).toEqual(before);
	});

	const patchOf = (text: string) => {
		write("a.md", text);
		const patch = path.join(sb.dir, "check.patch");
		fs.writeFileSync(patch, git("diff", "HEAD", "-U0", "--", "a.md"));
		git("checkout", "--", "a.md");
		return patch;
	};

	it.each<[string, () => string[], string]>([
		["--tree with it", () => ["--tree", "--", "a.md"], "not both"],
		["no change", () => ["--", "a.md"], "nothing to commit"],
		["an unknown path", () => ["--", "nowhere.md"], "exists nowhere"],
		[
			"a patch that does not apply",
			() => {
				const patch = path.join(sb.dir, "bare.patch");
				fs.writeFileSync(
					patch,
					"diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1 +0,0 @@\n-not in HEAD\n",
				);
				return ["--patch", patch];
			},
			"the patch does not apply to HEAD",
		],
		[
			"a patch not cut against HEAD",
			() => {
				const patch = patchOf("a\nmine\n");
				write("a.md", "moved\n");
				git("commit", "-qm", "move", "--", "a.md");
				write("a.md", "moved\nmine\n");
				return ["--patch", patch];
			},
			"was not cut against HEAD",
		],
	])("refuses %s, exit 2, logging no outcome", (_, args, why) => {
		const given = args();
		const before = readLog();
		const r = check(given);
		expect(r.stderr).toContain(why);
		expect(r.status).toBe(2);
		expect(readLog()).toBe(before);
	});
});
